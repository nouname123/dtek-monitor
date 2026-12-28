import fs from "node:fs"
import path from "node:path"

import { LAST_MESSAGE_FILE } from "./constants.js"

export function capitalize(str) {
  if (typeof str !== "string" || !str) return ""
  return str[0].toUpperCase() + str.slice(1).toLowerCase()
}

function loadRawState() {
  if (!fs.existsSync(LAST_MESSAGE_FILE)) return {}

  try {
    const rawData = fs.readFileSync(LAST_MESSAGE_FILE, "utf8").trim()
    if (!rawData || rawData === "{}") return {}
    const parsed = JSON.parse(rawData)
    return parsed && typeof parsed === "object" ? parsed : {}
  } catch (e) {
    return {}
  }
}

function writeRawState(state) {
  fs.mkdirSync(path.dirname(LAST_MESSAGE_FILE), { recursive: true })
  const hasActive = Boolean(state.message_id)
  const hasResolved =
    Array.isArray(state.resolved_messages) && state.resolved_messages.length > 0

  if (!hasActive && !hasResolved) {
    // Замість видалення ми просто чистимо файл. Git буде задоволений.
    fs.writeFileSync(LAST_MESSAGE_FILE, "{}")
    return
  }

  fs.writeFileSync(LAST_MESSAGE_FILE, JSON.stringify(state))
}

export function loadLastMessage() {
  const state = loadRawState()
  if (!state.message_id) return null
  return state
}

export function loadResolvedMessages() {
  const state = loadRawState()
  return Array.isArray(state.resolved_messages) ? state.resolved_messages : []
}

export function saveLastMessage({
  date,
  message_id,
  sub_type,
  start_date,
  end_date,
  reply_message_ids = [],
  reason_history = [],
  period_history = [],
  resolved_messages,
} = {}) {
  const existing = loadRawState()
  const resolved =
    resolved_messages !== undefined
      ? resolved_messages
      : Array.isArray(existing.resolved_messages)
        ? existing.resolved_messages
        : []

  const nextState = {
    message_id,
    date,
    sub_type,
    start_date,
    end_date,
    reply_message_ids,
  }
  if (Array.isArray(reason_history) && reason_history.length > 0) {
    nextState.reason_history = reason_history
  }
  if (Array.isArray(period_history) && period_history.length > 0) {
    nextState.period_history = period_history
  }
  if (resolved.length > 0) {
    nextState.resolved_messages = resolved
  }

  writeRawState(nextState)
}

export function saveResolvedMessages(resolvedMessages) {
  const existing = loadRawState()
  const nextState = {}
  if (existing.message_id) {
    nextState.message_id = existing.message_id
    nextState.date = existing.date
    nextState.sub_type = existing.sub_type
    nextState.start_date = existing.start_date
    nextState.end_date = existing.end_date
    nextState.reply_message_ids = Array.isArray(existing.reply_message_ids)
      ? existing.reply_message_ids
      : []
    if (
      Array.isArray(existing.reason_history) &&
      existing.reason_history.length > 0
    ) {
      nextState.reason_history = existing.reason_history
    }
    if (
      Array.isArray(existing.period_history) &&
      existing.period_history.length > 0
    ) {
      nextState.period_history = existing.period_history
    }
  }
  if (Array.isArray(resolvedMessages) && resolvedMessages.length > 0) {
    nextState.resolved_messages = resolvedMessages
  }

  writeRawState(nextState)
}

export function clearActiveMessage({ resolved_messages } = {}) {
  const resolved =
    resolved_messages !== undefined ? resolved_messages : loadResolvedMessages()
  writeRawState(resolved.length > 0 ? { resolved_messages: resolved } : {})
}

export function deleteLastMessage() {
  clearActiveMessage()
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
