// backend/server.js
const express = require('express');
const cron = require('node-cron');
const axios = require('axios');
const cors = require('cors');
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const sgMail = require('@sendgrid/mail');

const app = express();
app.use(express.json());
app.use(cors()); // allow frontend to fetch

// ENV
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY; // should be the SERVICE ROLE key on the server
const SENDGRID_API_KEY = process.env.SENDGRID_API_KEY;
const NOTIFY_EMAIL = process.env.NOTIFY_EMAIL;
const TIMEZONE = process.env.TIMEZONE || 'America/New_York';

if (!OPENAI_API_KEY) console.warn('WARNING: OPENAI_API_KEY not set');
if (!SUPABASE_URL || !SUPABASE_KEY) console.warn('WARNING: SUPABASE keys not set');

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

if (SENDGRID_API_KEY) {
  sgMail.setApiKey(SENDGRID_API_KEY);
}

// --- Helpers ---
async function getPromptsFromDB() {
  const { data, error } = await supabase.from('prompts').select('id, prompt_text').order('id', { ascending: true });
  if (error) {
    console.error('Error fetching prompts from Supabase:', error);
    return [];
  }
  return data.map(r => r.prompt_text);
}

async function saveResultToDB(promptText, responseText) {
  try {
    const { data, error } = await supabase
      .from('prompts_results')
      .insert({
        prompt_text: promptText,
        response_text: responseText,
        run_date: new Date().toISOString()
      })
      .select();
    if (error) console.error('Supabase insert error', error);
    return data;
  } catch (err) {
    console.error('saveResult error', err);
  }
}

async function callOpenAI(prompt) {
  try {
    const resp = await axios.post(
      'https://api.openai.com/v1/chat/completions',
      {
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: prompt }],
        max_tokens: 400
      },
      {
        headers: {
          'Authorization': `Bearer ${OPENAI_API_KEY}`,
          'Content-Type': 'application/json'
        }
      }
    );
    return resp.data.choices?.[0]?.message?.content || null;
  } catch (err) {
    console.error('OpenAI call failed', err?.response?.data || err.message);
    return null;
  }
}

async function sendSummaryEmail(subject, htmlBody, textBody) {
  if (!SENDGRID_API_KEY || !NOTIFY_EMAIL) {
    console.log('SendGrid or NOTIFY_EMAIL not configured, skipping email.');
    return;
  }
  try {
    const msg = {
      to: NOTIFY_EMAIL,
      from: NOTIFY_EMAIL,
      subject,
      text: textBody,
      html: htmlBody
    };
    await sgMail.send(msg);
  } catch (err) {
    console.error('SendGrid error', err);
  }
}

// --- Main run ---
async function runPromptsAndNotify() {
  console.log('Running prompts at', new Date().toISOString());
  const prompts = await getPromptsFromDB();
  if (!prompts || prompts.length === 0) {
    console.log('No prompts found in DB. Exiting run.');
    return;
  }

  let summary = [];
  for (let p of prompts) {
    const r = await callOpenAI(p);
    summary.push({ prompt: p, result: r });
    await saveResultToDB(p, r || 'ERROR');
  }

  const subject = `Daily prompts results — ${new Date().toLocaleDateString('en-US', { timeZone: TIMEZONE })}`;
  const html = '<h3>Daily prompts results</h3>' + summary.map(s => `<h4>${s.prompt}</h4><p>${s.result || '[no response]'}</p>`).join('');
  const text = summary.map(s => `${s.prompt}\n${s.result || '[no response]'}`).join('\n\n');
  await sendSummaryEmail(subject, html, text);
}

// --- API endpoints ---
// Get prompts (reads from Supabase)
app.get('/prompts', async (req, res) => {
  try {
    const { data, error } = await supabase.from('prompts').select('prompt_text').order('id', { ascending: true });
    if (error) return res.status(500).json({ error: error.message });
    const prompts = data.map(r => r.prompt_text);
    res.json({ prompts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Replace prompts (delete all + insert new)
app.post('/prompts', async (req, res) => {
  const newPrompts = req.body.prompts;
  if (!Array.isArray(newPrompts)) return res.status(400).json({ error: 'prompts must be an array' });

  try {
    // delete existing prompts
    const { data: existing } = await supabase.from('prompts').select('id');
    if (existing && existing.length) {
      const ids = existing.map(r => r.id);
      await supabase.from('prompts').delete().in('id', ids);
    }
    // insert new prompts
    const rows = newPrompts.map(p => ({ prompt_text: p }));
    const { data, error } = await supabase.from('prompts').insert(rows).select();
    if (error) return res.status(500).json({ error: error.message });
    res.json({ ok: true, prompts: newPrompts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// manual run trigger
app.post('/run-now', async (req, res) => {
  try {
    await runPromptsAndNotify();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// schedule - runs at 08:00 server time by default (change cron if needed)
cron.schedule('0 8 * * *', () => {
  runPromptsAndNotify();
}, { timezone: TIMEZONE });

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log('Server listening on', PORT);
});
