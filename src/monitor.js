import { chromium } from "playwright"

import {
  TELEGRAM_BOT_TOKEN,
  TELEGRAM_CHAT_ID,
  TELEGRAM_TOPIC_ID,
  CITY,
  STREET,
  HOUSE,
  SHUTDOWNS_PAGE,
} from "./constants.js"

import {
  capitalize,
  checkIsNight,
  clearActiveMessage,
  deleteLastMessage,
  getCurrentTime,
  loadLastMessage,
  loadResolvedMessages,
  saveLastMessage,
  saveResolvedMessages,
} from "./helpers.js"

const RESOLVED_RETENTION_MS = 24 * 60 * 60 * 1000

const GET_INFO_MAX_ATTEMPTS = 3
const GET_INFO_RETRY_DELAY_MS = 5000

async function getInfo(attempt = 1) {
  console.log(
    `🌀 Getting info${attempt > 1 ? ` (attempt ${attempt}/${GET_INFO_MAX_ATTEMPTS})` : ""}...`
  )

  const browser = await chromium.launch({ headless: true })
  let lastError

  try {
    const browserPage = await browser.newPage()
    await browserPage.goto(SHUTDOWNS_PAGE, {
      waitUntil: "load",
      timeout: 60000, // Збільшимо таймаут до 60с, бо сайт ДТЕК буває повільним
    })

    const csrfTokenTag = await browserPage.waitForSelector(
      'meta[name="csrf-token"]',
      { state: "attached" }
    )
    const csrfToken = await csrfTokenTag.getAttribute("content")

    const info = await browserPage.evaluate(
      async ({ CITY, STREET, csrfToken }) => {
        const formData = new URLSearchParams()
        formData.append("method", "getHomeNum")
        // formData.append("data[0][name]", "city")
        // formData.append("data[0][value]", CITY)
        formData.append("data[0][name]", "street")
        formData.append("data[0][value]", STREET)
        formData.append("data[1][name]", "updateFact")
        formData.append("data[1][value]", new Date().toLocaleString("uk-UA"))

        const response = await fetch("/ua/ajax", {
          method: "POST",
          headers: {
            "x-requested-with": "XMLHttpRequest",
            "x-csrf-token": csrfToken,
          },
          body: formData,
        })
        return await response.json()
      },
      { CITY, STREET, csrfToken }
    )

    if (!info?.data) {
      throw Error("empty response or missing data")
    }

    console.log("✅ Getting info finished.")
    return info
  } catch (error) {
    lastError = error
    console.error(`❌ Getting info failed: ${error.message}`)
  } finally {
    await browser.close()
  }

  if (attempt < GET_INFO_MAX_ATTEMPTS) {
    console.log(`⏳ Retrying in ${GET_INFO_RETRY_DELAY_MS / 1000}s...`)
    await new Promise((resolve) =>
      setTimeout(resolve, GET_INFO_RETRY_DELAY_MS)
    )
    return await getInfo(attempt + 1)
  }

  throw Error(
    `❌ Getting info failed after ${GET_INFO_MAX_ATTEMPTS} attempts: ${lastError?.message}`
  )
}

function checkIsOutage(info) {
  console.log("🌀 Checking power outage...")

  if (!info?.data) {
    // Якщо дані не прийшли, вважаємо що це помилка, а не відсутність відключення
    // Краще викинути помилку, щоб не видалити випадково файл повідомлення
    throw Error("❌ Power outage info missed or empty response.")
  }

  const house = info.data[HOUSE]
  if (!house) {
    throw Error(`❌ House "${HOUSE}" not found in DTEK response.`)
  }

  const { sub_type, start_date, end_date, type } = house
  
  // Перевірка: чи є хоч якісь дані про відключення
  const isOutageDetected =
    (sub_type && sub_type !== "") || 
    (start_date && start_date !== "") || 
    (end_date && end_date !== "") || 
    (type && type !== "")

  isOutageDetected
    ? console.log("🚨 Power outage detected!")
    : console.log("⚡️ No power outage!")

  return isOutageDetected
}

function parseDateTime(value) {
  if (!value || typeof value !== "string") return {}
  const timeMatch = value.match(/\b(\d{1,2}:\d{2})\b/)
  const dateMatch = value.match(/\b(\d{2}\.\d{2})\.(\d{4})\b/)
  return {
    time: timeMatch?.[1],
    shortDate: dateMatch?.[1],
    fullDate: dateMatch?.[0],
  }
}

function buildPinnedTitle(subType, startDate, endDate) {
  const lowerReason = (subType || "").toLowerCase()
  const isAccident = lowerReason.includes("авар")
  const isEmergency = lowerReason.includes("екст")
  const label = isAccident
    ? "🚨 Немає світла (аварія)"
    : isEmergency
      ? "🚨 Немає світла (екстрене)"
      : "🪫 Немає світла"

  const start = parseDateTime(startDate)
  const end = parseDateTime(endDate)

  let endLabel = "час невідомо"
  if (end.time) {
    const isOtherDay =
      end.fullDate && start.fullDate && end.fullDate !== start.fullDate
    endLabel = isOtherDay
      ? `до ${end.time} ${end.shortDate}`
      : `до ${end.time}`
  } else if (endDate?.trim()) {
    endLabel = `до ${endDate.trim()}`
  }

  return `${label} • ${endLabel}`
}

const MAX_HISTORY_ENTRIES = 10

function appendUniqueHistory(history, previousValue) {
  const list = Array.isArray(history) ? [...history] : []
  const cleaned = (previousValue || "").trim()
  if (!cleaned) return list
  if (list[list.length - 1] !== cleaned) {
    list.push(cleaned)
  }
  return list.slice(-MAX_HISTORY_ENTRIES)
}

function formatFieldWithHistory(label, history, currentValue, tag) {
  const prevItems = Array.isArray(history) ? history.filter(Boolean) : []
  if (prevItems.length === 0) {
    return `${label} <${tag}>${currentValue}</${tag}>`
  }
  const struck = prevItems.map((item) => `<s>${item}</s>`).join("\n")
  return `${label}\n${struck}\n<${tag}>${currentValue}</${tag}>`
}

function formatPeriod(startDate, endDate) {
  const begin = startDate ? startDate.trim() : "Невідомо"
  const end = endDate ? endDate.trim() : "Невідомо"
  return `${begin} — ${end}`
}

function computeNextHistory(lastMessage, snapshot) {
  let reasonHistory = Array.isArray(lastMessage?.reason_history)
    ? [...lastMessage.reason_history]
    : []
  let periodHistory = Array.isArray(lastMessage?.period_history)
    ? [...lastMessage.period_history]
    : []

  if (lastMessage && hasSnapshot(lastMessage)) {
    const prevReason = capitalize(lastMessage.sub_type) || "Невідомо"
    const currReason = capitalize(snapshot.sub_type) || "Невідомо"
    if (prevReason !== currReason) {
      reasonHistory = appendUniqueHistory(reasonHistory, prevReason)
    }

    const prevPeriod = formatPeriod(lastMessage.start_date, lastMessage.end_date)
    const currPeriod = formatPeriod(snapshot.start_date, snapshot.end_date)
    if (prevPeriod !== currPeriod) {
      periodHistory = appendUniqueHistory(periodHistory, prevPeriod)
    }
  }

  return { reasonHistory, periodHistory }
}

function generateMessage(info, { reason_history = [], period_history = [] } = {}) {
  console.log("🌀 Generating message...")

  const { sub_type, start_date, end_date } = info?.data?.[HOUSE] || {}
  const { updateTimestamp } = info || {}

  const reason = capitalize(sub_type) || "Невідомо"
  const period = formatPeriod(start_date, end_date)
  const update = updateTimestamp || "Невідомо"
  const title = buildPinnedTitle(sub_type, start_date, end_date)

  return [
    `<b>${title}</b>`,
    "",
    formatFieldWithHistory("⚠️ <b>Причина:</b>", reason_history, reason, "i"),
    formatFieldWithHistory("🕒 <b>Період:</b>", period_history, period, "code"),
    "",
    `<blockquote>🤖 Автоматичне сповіщення за даними <a href="${SHUTDOWNS_PAGE}">сайту ДТЕК</a>.`,
    "Інформація оновлюється кожні 10 хвилин. Після відновлення повідомлення буде позначено як завершене.</blockquote>",
    "",
    `🔄 <i>Оновлено на сайті: ${update}</i>`,
    `👁 <i>Перевірено: ${getCurrentTime()}</i>`,
  ].join("\n")
}

function generateResolvedMessage(lastMessage, info) {
  const { updateTimestamp } = info || {}
  const reason = capitalize(lastMessage.sub_type) || "Невідомо"
  const period = formatPeriod(lastMessage.start_date, lastMessage.end_date)
  const update = updateTimestamp || "Невідомо"
  const checkedAt = getCurrentTime()

  const quoteLines = [
    formatFieldWithHistory(
      "Причина:",
      lastMessage.reason_history,
      reason,
      "i"
    ),
    formatFieldWithHistory(
      "Період:",
      lastMessage.period_history,
      period,
      "code"
    ),
    `Оновлено на сайті: ${update}`,
    `Перевірено: ${checkedAt}`,
    "",
    `Сайт <a href="${SHUTDOWNS_PAGE}">ДТЕК</a> перестав показувати ці дані, тому подію автоматично позначено як завершену.`,
  ]

  return [
    `✅ <b>Електропостачання</b> · завершено <i>(${checkedAt})</i>`,
    `<blockquote expandable>${quoteLines.join("\n")}</blockquote>`,
  ].join("\n")
}

function getOutageSnapshot(info) {
  const { sub_type, start_date, end_date } = info?.data?.[HOUSE] || {}
  return {
    sub_type: (sub_type || "").trim(),
    start_date: (start_date || "").trim(),
    end_date: (end_date || "").trim(),
  }
}

function hasSnapshot(lastMessage) {
  return (
    lastMessage.sub_type !== undefined ||
    lastMessage.start_date !== undefined ||
    lastMessage.end_date !== undefined
  )
}

function buildChangeMessage(prev, curr) {
  const lines = []

  if ((prev.sub_type || "") !== curr.sub_type) {
    const prevReason = capitalize(prev.sub_type) || "Невідомо"
    const currReason = capitalize(curr.sub_type) || "Невідомо"
    lines.push(
      `⚠️ <b>Причина:</b> <i>${prevReason}</i> → <i>${currReason}</i>`
    )
  }

  if ((prev.start_date || "") !== curr.start_date) {
    const prevStart = prev.start_date || "Невідомо"
    const currStart = curr.start_date || "Невідомо"
    lines.push(
      `🕒 <b>Початок:</b> <code>${prevStart}</code> → <code>${currStart}</code>`
    )
  }

  if ((prev.end_date || "") !== curr.end_date) {
    const prevEnd = prev.end_date || "Невідомо"
    const currEnd = curr.end_date || "Невідомо"
    lines.push(
      `🕒 <b>Відновлення:</b> <code>${prevEnd}</code> → <code>${currEnd}</code>`
    )
  }

  if (lines.length === 0) return null

  return ["<b>🔄 ДТЕК оновив дані:</b>", "", ...lines].join("\n")
}

function isMessageLostError(description) {
  return /message to edit not found|message can't be edited|message_id_invalid/i.test(
    description || ""
  )
}

async function callTelegram(method, payload) {
  const response = await fetch(
    `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  )
  return await response.json()
}

async function deletePinServiceMessage(pinnedMessageId) {
  try {
    await new Promise((resolve) => setTimeout(resolve, 1500))

    const data = await callTelegram("getUpdates", {
      offset: -20,
      allowed_updates: ["message", "channel_post"],
    })
    if (!data.ok || !Array.isArray(data.result)) return

    for (const update of data.result) {
      const post = update.message || update.channel_post
      if (!post?.pinned_message) continue
      if (String(post.chat?.id) !== String(TELEGRAM_CHAT_ID)) continue
      if (post.pinned_message.message_id !== pinnedMessageId) continue

      await deleteMessageById(post.message_id)
    }
  } catch (error) {
    console.error("🟡 Failed to delete pin service message:", error.message)
  }
}

async function pinMessage(messageId) {
  try {
    const data = await callTelegram("pinChatMessage", {
      chat_id: TELEGRAM_CHAT_ID,
      message_id: messageId,
      disable_notification: true,
    })
    if (data.ok) {
      console.log("📌 Message pinned silently.")
      await deletePinServiceMessage(messageId)
    } else {
      console.error("🟡 Failed to pin message:", data.description)
    }
  } catch (error) {
    console.error("🟡 Failed to pin message:", error.message)
  }
}

async function unpinMessage(messageId) {
  try {
    const data = await callTelegram("unpinChatMessage", {
      chat_id: TELEGRAM_CHAT_ID,
      message_id: messageId,
    })
    if (data.ok) {
      console.log("📍 Message unpinned.")
    } else {
      console.error("🟡 Failed to unpin message:", data.description)
    }
  } catch (error) {
    console.error("🟡 Failed to unpin message:", error.message)
  }
}

async function deleteMessageById(messageId) {
  try {
    const data = await callTelegram("deleteMessage", {
      chat_id: TELEGRAM_CHAT_ID,
      message_id: messageId,
    })
    if (data.ok) {
      console.log(`🗑️ Message ${messageId} deleted successfully.`)
    } else {
      console.error(
        `🟡 Failed to delete message ${messageId}:`,
        data.description
      )
    }
  } catch (error) {
    console.error(`🔴 Failed to delete message ${messageId}:`, error.message)
  }
}

async function deleteTrackedMessages(lastMessage) {
  if (lastMessage.message_id) {
    await unpinMessage(lastMessage.message_id)
  }

  const replyIds = Array.isArray(lastMessage.reply_message_ids)
    ? lastMessage.reply_message_ids
    : []
  for (const replyId of replyIds) {
    await deleteMessageById(replyId)
  }

  if (lastMessage.message_id) {
    await deleteMessageById(lastMessage.message_id)
  }
}

function getTopicPayload() {
  const raw = (TELEGRAM_TOPIC_ID || "").trim()
  if (!raw) return {}
  const id = Number(raw)
  if (!Number.isInteger(id) || id <= 0) {
    console.warn(`🟡 Invalid TELEGRAM_TOPIC_ID "${raw}", ignoring.`)
    return {}
  }
  return { message_thread_id: id }
}

async function sendNotification(info, snapshot, allowRecreate = true) {
  if (!TELEGRAM_BOT_TOKEN)
    throw Error("❌ Missing telegram bot token or chat id.")
  if (!TELEGRAM_CHAT_ID) throw Error("❌ Missing telegram chat id.")

  console.log("🌀 Sending notification...")

  const lastMessage = loadLastMessage() || {}
  const disableNotification = checkIsNight()
  const { reasonHistory, periodHistory } = computeNextHistory(
    lastMessage.message_id ? lastMessage : null,
    snapshot
  )
  const message = generateMessage(info, {
    reason_history: reasonHistory,
    period_history: periodHistory,
  })

  // Логіка проста: якщо message_id є — Telegram відредагує старе повідомлення з історією змін.
  // Якщо немає — надішле нове в гілку та закріпить його без звуку.
  try {
    if (!lastMessage.message_id) {
      const data = await callTelegram("sendMessage", {
        chat_id: TELEGRAM_CHAT_ID,
        ...getTopicPayload(),
        text: message,
        parse_mode: "HTML",
        disable_notification: disableNotification,
        link_preview_options: { is_disabled: true },
      })

      if (data.ok) {
        saveLastMessage({
          message_id: data.result.message_id,
          date: data.result.date,
          ...snapshot,
          reply_message_ids: [],
          reason_history: [],
          period_history: [],
        })
        console.log(
          `🟢 Notification sent (${disableNotification ? "silent night" : "sound day"}).`
        )
        await pinMessage(data.result.message_id)
      } else {
        console.error("🔴 Telegram API error:", data)
      }
      return
    }

    const data = await callTelegram("editMessageText", {
      chat_id: TELEGRAM_CHAT_ID,
      message_id: lastMessage.message_id,
      text: message,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    })

    // Якщо повідомлення видалили вручну — скидаємо активний стан і шлемо нове (інші повідомлення не чіпаємо)
    if (!data.ok && isMessageLostError(data.description)) {
      console.log("🟡 Previous message not found/editable, resetting state...")
      clearActiveMessage()

      if (allowRecreate) {
        return await sendNotification(info, snapshot, false)
      }
      return
    }

    const isNotModified =
      !data.ok && data.description?.includes("message is not modified")

    if (!data.ok && !isNotModified) {
      console.error("🔴 Telegram API error:", data)
      return
    }

    if (isNotModified) {
      console.log("🟡 Message content is the same, skipping edit.")
    } else {
      console.log("🟢 Notification updated.")
    }

    const updatedDate = data.ok ? data.result.date : lastMessage.date
    const replyIds = Array.isArray(lastMessage.reply_message_ids)
      ? [...lastMessage.reply_message_ids]
      : []

    const changeText = hasSnapshot(lastMessage)
      ? buildChangeMessage(lastMessage, snapshot)
      : null

    if (changeText) {
      const replyData = await callTelegram("sendMessage", {
        chat_id: TELEGRAM_CHAT_ID,
        text: changeText,
        parse_mode: "HTML",
        disable_notification: disableNotification,
        reply_parameters: {
          message_id: lastMessage.message_id,
          allow_sending_without_reply: true,
        },
      })

      if (replyData.ok) {
        replyIds.push(replyData.result.message_id)
        saveLastMessage({
          message_id: lastMessage.message_id,
          date: updatedDate,
          ...snapshot,
          reply_message_ids: replyIds,
          reason_history: reasonHistory,
          period_history: periodHistory,
        })
        console.log(
          `🔁 Change reply sent (${disableNotification ? "silent night" : "sound day"}).`
        )
      } else {
        console.error("🔴 Failed to send change reply:", replyData)
        // Історію й снапшот оновлюємо окремо: якщо reply не пройшов, залишаємо старий снапшот для повтору reply
        saveLastMessage({
          message_id: lastMessage.message_id,
          date: updatedDate,
          sub_type: lastMessage.sub_type,
          start_date: lastMessage.start_date,
          end_date: lastMessage.end_date,
          reply_message_ids: replyIds,
          reason_history: lastMessage.reason_history || [],
          period_history: lastMessage.period_history || [],
        })
      }
      return
    }

    saveLastMessage({
      message_id: lastMessage.message_id,
      date: updatedDate,
      ...snapshot,
      reply_message_ids: replyIds,
      reason_history: reasonHistory,
      period_history: periodHistory,
    })
  } catch (error) {
    console.log("🔴 Notification failed.", error.message)
    // На мережевих помилках файл НЕ видаляємо, щоб не втратити зв'язок з повідомленням.
  }
}

async function markOutageResolved(lastMessage, info) {
  console.log(
    "💚 Power restored! Unpinning, deleting update replies, and marking message as resolved..."
  )

  if (lastMessage.message_id) {
    await unpinMessage(lastMessage.message_id)
  }

  const replyIds = Array.isArray(lastMessage.reply_message_ids)
    ? lastMessage.reply_message_ids
    : []

  try {
    const resolvedText = generateResolvedMessage(lastMessage, info)
    const data = await callTelegram("editMessageText", {
      chat_id: TELEGRAM_CHAT_ID,
      message_id: lastMessage.message_id,
      text: resolvedText,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    })

    if (!data.ok && isMessageLostError(data.description)) {
      console.log(
        "🟡 Outage message was already deleted manually, deleting update replies..."
      )
      for (const replyId of replyIds) {
        await deleteMessageById(replyId)
      }
      clearActiveMessage({ resolved_messages: [] })
      return
    }

    const isNotModified =
      !data.ok && data.description?.includes("message is not modified")
    if (!data.ok && !isNotModified) {
      console.error("🔴 Failed to edit resolved message:", data)
      return
    }

    for (const replyId of replyIds) {
      await deleteMessageById(replyId)
    }

    clearActiveMessage({ resolved_messages: [] })
    console.log(
      "🟢 Message marked as resolved, update replies deleted, main kept in history."
    )
  } catch (error) {
    console.error("🔴 Failed to mark outage as resolved:", error.message)
    // На мережевих помилках залишаємо активний стан, щоб наступна перевірка повторила.
  }
}

async function run() {
  const info = await getInfo()
  const isOutage = checkIsOutage(info)

  // Сценарій 1: Світло Є
  if (!isOutage) {
    const lastMessage = loadLastMessage()

    if (lastMessage) {
      await markOutageResolved(lastMessage, info)
    } else {
      console.log("✅ Stable power supply. No action needed.")
    }
    return
  }

  // Сценарій 2: Світла НЕМАЄ (isOutage = true)
  if (isOutage) {
    const snapshot = getOutageSnapshot(info)
    await sendNotification(info, snapshot)
  }
}

run().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
