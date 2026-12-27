import fs from "node:fs"
import path from "node:path"

import { LAST_MESSAGE_FILE } from "./constants.js"

export function capitalize(str) {
  if (typeof str !== "string" || !str) return ""
  return str[0].toUpperCase() + str.slice(1).toLowerCase()
}

export function loadLastMessage() {
  if (!fs.existsSync(LAST_MESSAGE_FILE)) return null

  try {
    const rawData = fs.readFileSync(LAST_MESSAGE_FILE, "utf8").trim()
    if (!rawData || rawData === "{}") return null

    const lastMessage = JSON.parse(rawData)
    if (!lastMessage.message_id) return null

    return lastMessage
  } catch (e) {
    return null
  }
}

export function saveLastMessage({
  date,
  message_id,
  sub_type,
  start_date,
  end_date,
  reply_message_ids = [],
} = {}) {
  // Цей рядок автоматично створює папку artifacts, якщо її немає
  fs.mkdirSync(path.dirname(LAST_MESSAGE_FILE), { recursive: true })
  fs.writeFileSync(
    LAST_MESSAGE_FILE,
    JSON.stringify({
      message_id,
      date,
      sub_type,
      start_date,
      end_date,
      reply_message_ids,
    })
  )
}

export function deleteLastMessage() {
  // Цей рядок теж відновлює папку, якщо її хтось видалив
  fs.mkdirSync(path.dirname(LAST_MESSAGE_FILE), { recursive: true })
  // Замість видалення ми просто чистимо файл. Git буде задоволений.
  fs.writeFileSync(LAST_MESSAGE_FILE, "{}")
}

export function checkIsNight() {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Kyiv",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(new Date())
  )

  return hour >= 22 || hour < 8
}

export function getCurrentTime() {
  const now = new Date()

  const date = now.toLocaleDateString("uk-UA", {
    timeZone: "Europe/Kyiv",
  })

  const time = now.toLocaleTimeString("uk-UA", {
    timeZone: "Europe/Kyiv",
    hour: "2-digit",
    minute: "2-digit",
  })

  return `${time} ${date}`
}
