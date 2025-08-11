# Optional Python runner for Render cron (alternative)
import os
import requests
from datetime import datetime

OPENAI_API_KEY = os.getenv("OPENAI_API_KEY")
SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_KEY")
PUSHOVER_TOKEN = os.getenv("PUSHOVER_TOKEN")
PUSHOVER_USER = os.getenv("PUSHOVER_USER")

def get_prompts():
    url = f"{SUPABASE_URL}/rest/v1/prompts?select=prompt_text"
    headers = {
        'apikey': SUPABASE_KEY,
        'Authorization': f'Bearer {SUPABASE_KEY}'
    }
    r = requests.get(url, headers=headers)
    r.raise_for_status()
    return [row['prompt_text'] for row in r.json()]

def save_result(prompt, response):
    url = f"{SUPABASE_URL}/rest/v1/prompts_results"
    headers = {
        'apikey': SUPABASE_KEY,
        'Authorization': f'Bearer {SUPABASE_KEY}',
        'Content-Type': 'application/json'
    }
    payload = [{
        'prompt_text': prompt,
        'response_text': response,
        'run_date': datetime.utcnow().isoformat()
    }]
    r = requests.post(url, headers=headers, json=payload)
    r.raise_for_status()
    return r.json()

def call_openai(prompt):
    url = 'https://api.openai.com/v1/chat/completions'
    headers = {'Authorization': f'Bearer {OPENAI_API_KEY}', 'Content-Type': 'application/json'}
    payload = {
        'model': 'gpt-4o-mini',
        'messages': [{'role':'user','content':prompt}],
        'max_tokens': 400
    }
    r = requests.post(url, headers=headers, json=payload)
    r.raise_for_status()
    data = r.json()
    return data['choices'][0]['message']['content']

def send_pushover(message):
    if not PUSHOVER_TOKEN or not PUSHOVER_USER:
        return
    requests.post('https://api.pushover.net/1/messages.json', data={
        'token': PUSHOVER_TOKEN,
        'user': PUSHOVER_USER,
        'message': message
    })

def main():
    prompts = get_prompts()
    if not prompts:
        print('No prompts found.')
        return
    for p in prompts:
        try:
            res = call_openai(p)
            save_result(p, res)
        except Exception as e:
            print('Error for prompt', p, e)
    send_pushover('Your daily prompts are ready!')

if __name__ == '__main__':
    main()
