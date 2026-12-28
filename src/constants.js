import path from "node:path"

export const {
  TELEGRAM_BOT_TOKEN,
  TELEGRAM_CHAT_ID,
  TELEGRAM_TOPIC_ID,
  CITY,
  STREET,
  HOUSE,
} = process.env

export const SHUTDOWNS_PAGE = "https://www.dtek-kem.com.ua/ua/shutdowns"

export const LAST_MESSAGE_FILE = path.resolve("artifacts", `last-message.json`)
