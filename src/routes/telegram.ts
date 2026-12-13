import { timingSafeEqual } from 'node:crypto'
import { google } from '@ai-sdk/google'
import { generateText, type LanguageModel } from 'ai'
import { Hono } from 'hono'

const DEFAULT_MODEL_ID = 'gemini-3.5-flash-lite'
const TELEGRAM_MAX_MESSAGE_LENGTH = 4096

interface TelegramChat {
  id: number
}

interface TelegramMessage {
  message_id: number
  chat: TelegramChat
  text?: string
  caption?: string
}

interface TelegramUpdate {
  update_id: number
  message?: TelegramMessage
}

interface TelegramApiResponse {
  ok: boolean
  description?: string
}

export interface TelegramRouteOptions {
  model?: LanguageModel
  fetch?: typeof fetch
}

function secretsMatch(received: string | undefined, expected: string): boolean {
  if (!received) return false
  const receivedBuf = Buffer.from(received, 'utf8')
  const expectedBuf = Buffer.from(expected, 'utf8')
  return receivedBuf.length === expectedBuf.length && timingSafeEqual(receivedBuf, expectedBuf)
}

export function createTelegramRoute(options: TelegramRouteOptions = {}) {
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
    const userText = (
      typeof message?.text === 'string'
        ? message.text
        : typeof message?.caption === 'string'
          ? message.caption
          : ''
    ).trim()

    if (!message || typeof message.chat?.id !== 'number' || !userText) {
      return c.json({ ok: true, ignored: true }, 200)
    }

    const botToken = process.env.TELEGRAM_BOT_TOKEN
    if (!botToken) {
      return c.json({ ok: false, error: 'TELEGRAM_BOT_TOKEN is not configured' }, 500)
    }

    if (!options.model && !process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
      return c.json({ ok: false, error: 'GOOGLE_GENERATIVE_AI_API_KEY is not configured' }, 500)
    }

    const model = options.model ?? google(DEFAULT_MODEL_ID)

    let replyText: string
    try {
      const { text } = await generateText({
        model,
        instructions: 'You are a helpful, concise personal assistant replying on Telegram.',
        prompt: userText,
      })
      replyText = (text.trim() || 'I could not generate a response.').slice(
        0,
        TELEGRAM_MAX_MESSAGE_LENGTH,
      )
    } catch (err) {
      console.error('AI generation failed:', err instanceof Error ? err.message : 'Unknown error')
      return c.json({ ok: false, error: 'Failed to generate AI response' }, 502)
    }

    const fetchImpl = options.fetch ?? fetch
    let res: Response
    try {
      res = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: message.chat.id,
          text: replyText,
        }),
      })
    } catch (err) {
      console.error(
        'Telegram API request failed:',
        err instanceof Error ? err.message : 'Network error',
      )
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

      console.error(`Telegram sendMessage error (${res.status}): ${description}`)

      if (res.status >= 400 && res.status < 500) {
        return c.json({ ok: true, skipped: true }, 200)
      }

      return c.json({ ok: false, error: 'Failed to send message to Telegram' }, 502)
    }

    return c.json({ ok: true }, 200)
  })

  return telegram
}

export default createTelegramRoute()
