import { timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'

interface TelegramChat {
  id: number
}

interface TelegramMessage {
  message_id: number
  chat: TelegramChat
}

interface TelegramUpdate {
  update_id: number
  message?: TelegramMessage
}

interface TelegramApiResponse {
  ok: boolean
  description?: string
}

function secretsMatch(received: string | undefined, expected: string): boolean {
  if (!received) return false
  const receivedBuf = Buffer.from(received, 'utf8')
  const expectedBuf = Buffer.from(expected, 'utf8')
  return receivedBuf.length === expectedBuf.length && timingSafeEqual(receivedBuf, expectedBuf)
}

const telegram = new Hono()

telegram.use('/webhook', async (c, next) => {
  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET
  if (!expectedSecret) {
    return c.json({ ok: false, error: 'TELEGRAM_WEBHOOK_SECRET is not configured' }, 500)
  }

  const receivedSecret = c.req.header('X-Telegram-Bot-Api-Secret-Token')
  if (!secretsMatch(receivedSecret, expectedSecret)) {
    return c.json({ ok: false, error: 'Unauthorized' }, 401)
  }

  await next()
})

telegram.post('/webhook', async (c) => {
  let update: unknown
  try {
    update = await c.req.json()
  } catch {
    return c.json({ ok: false, error: 'Invalid Telegram update payload' }, 400)
  }

  if (
    typeof update !== 'object' ||
    update === null ||
    typeof (update as TelegramUpdate).update_id !== 'number'
  ) {
    return c.json({ ok: false, error: 'Invalid Telegram update payload' }, 400)
  }

  const { message } = update as TelegramUpdate
  if (
    !message ||
    typeof message.message_id !== 'number' ||
    typeof message.chat?.id !== 'number'
  ) {
    return c.json({ ok: true, ignored: true }, 200)
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN
  if (!botToken) {
    return c.json({ ok: false, error: 'TELEGRAM_BOT_TOKEN is not configured' }, 500)
  }

  let res: Response
  try {
    res = await fetch(`https://api.telegram.org/bot${botToken}/copyMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: message.chat.id,
        from_chat_id: message.chat.id,
        message_id: message.message_id,
      }),
    })
  } catch (err) {
    console.error('Telegram API request failed:', err instanceof Error ? err.message : 'Network error')
    return c.json({ ok: false, error: 'Failed to send message to Telegram' }, 502)
  }

  if (!res.ok) {
    let description = `HTTP ${res.status}`
    try {
      const body = (await res.json()) as TelegramApiResponse
      if (body.description) {
        description = body.description
      }
    } catch {
      // Ignore non-JSON error responses from Telegram
    }

    console.error(`Telegram copyMessage error (${res.status}): ${description}`)

    if (res.status >= 400 && res.status < 500) {
      return c.json({ ok: true, skipped: true }, 200)
    }

    return c.json({ ok: false, error: 'Failed to send message to Telegram' }, 502)
  }

  return c.json({ ok: true }, 200)
})

export default telegram
