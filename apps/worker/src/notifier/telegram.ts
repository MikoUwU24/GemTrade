import type { DB } from "@gemtrade/db";
import { unlinkTelegramChat, unlinkTelegramChatByChatId } from "@gemtrade/notification-store";
import { Api, Bot } from "grammy";
import type { Kysely } from "kysely";

import type { WorkerLogger } from "../publish.js";
import type { RenderedMessage } from "./email-templates.js";
import type { ChannelSender, DeliveryTarget, SendResult } from "./send.js";

const HTTP_FORBIDDEN = 403;

const REPLY_MISSING_CODE =
  "Vui lòng mở liên kết kết nối từ trang Cài đặt thông báo của GemTrade.";
const REPLY_INVALID_CODE =
  "Liên kết đã hết hạn hoặc không hợp lệ. Vui lòng tạo liên kết mới trên GemTrade.";
const REPLY_LINKED =
  "Đã kết nối Telegram với tài khoản GemTrade. Bạn sẽ nhận thông báo tại đây. Gửi /stop để ngắt kết nối.";
const REPLY_UNLINKED =
  "Đã ngắt kết nối Telegram khỏi GemTrade. Bạn sẽ không nhận thêm thông báo tại đây.";
const REPLY_NOT_LINKED = "Tài khoản Telegram này hiện chưa kết nối với GemTrade.";
const REPLY_PRIVATE_CHAT_ONLY =
  "Vui lòng nhắn tin trực tiếp (chat riêng) với bot để kết nối tài khoản GemTrade.";

export interface TelegramStartInput {
  readonly chatId: number;
  readonly code: string;
  readonly chatType?: string;
  readonly now?: Date;
}

export interface TelegramStartResult {
  readonly linked: boolean;
  readonly reply: string;
}

export interface TelegramStopResult {
  readonly unlinked: boolean;
  readonly reply: string;
}

export type TelegramSendMessage = (chatId: number, text: string) => Promise<void>;

export interface TelegramSenderDeps {
  readonly db: Kysely<DB>;
  readonly sendMessage: TelegramSendMessage;
}

export interface TelegramBotDeps {
  readonly token: string;
  readonly db: Kysely<DB>;
  readonly now: () => Date;
  readonly log: WorkerLogger;
  readonly signal: AbortSignal;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readNumericProperty(error: object, key: string): number | null {
  if (!(key in error)) return null;
  const value = (error as Record<string, unknown>)[key];
  return typeof value === "number" ? value : null;
}

function isTelegramBlockedError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const errorCode =
    readNumericProperty(error, "error_code") ??
    readNumericProperty(error, "status") ??
    readNumericProperty(error, "responseCode");
  return errorCode === HTTP_FORBIDDEN;
}

function formatTelegramText(message: RenderedMessage): string {
  return `${message.subject}\n\n${message.text}`;
}

/** Atomically validates and consumes a one-time link code, linking chatId to the user. */
export async function handleTelegramStart(
  db: Kysely<DB>,
  input: TelegramStartInput,
): Promise<TelegramStartResult> {
  if (input.chatType !== undefined && input.chatType !== "private") {
    return { linked: false, reply: REPLY_PRIVATE_CHAT_ONLY };
  }
  const code = input.code.trim();
  if (code.length === 0) {
    return { linked: false, reply: REPLY_MISSING_CODE };
  }
  const now = input.now ?? new Date();

  const linked = await db.transaction().execute(async (trx) => {
    const consumed = await trx
      .deleteFrom("telegram_links")
      .where("code", "=", code)
      .where("expires_at", ">", now)
      .returning(["user_id"])
      .executeTakeFirst();
    if (consumed === undefined) return false;

    await trx.deleteFrom("telegram_chats").where("chat_id", "=", input.chatId).execute();
    await trx
      .insertInto("telegram_chats")
      .values({ user_id: consumed.user_id, chat_id: input.chatId, linked_at: now })
      .onConflict((oc) =>
        oc.column("user_id").doUpdateSet({ chat_id: input.chatId, linked_at: now }),
      )
      .execute();
    return true;
  });

  return linked
    ? { linked: true, reply: REPLY_LINKED }
    : { linked: false, reply: REPLY_INVALID_CODE };
}

/** Unlinks the Telegram chat when the user sends /stop to the bot. */
export async function handleTelegramStop(
  db: Kysely<DB>,
  input: { readonly chatId: number },
): Promise<TelegramStopResult> {
  const unlinked = await unlinkTelegramChatByChatId(db, input.chatId);
  return {
    unlinked,
    reply: unlinked ? REPLY_UNLINKED : REPLY_NOT_LINKED,
  };
}

/** Creates a TelegramSendMessage adapter backed by grammY's Bot API client. */
export function createTelegramApiSendMessage(token: string): TelegramSendMessage {
  const api = new Api(token);
  return async (chatId: number, text: string): Promise<void> => {
    await api.sendMessage(chatId, text);
  };
}

/** Creates a ChannelSender for Telegram; 403 bot-blocked permanently unlinks the chat (Ruling 6). */
export function createTelegramChannelSender(deps: TelegramSenderDeps): ChannelSender {
  return {
    channel: "telegram",
    async send(target: DeliveryTarget, message: RenderedMessage): Promise<SendResult> {
      if (target.telegramChatId === null || target.telegramChatId === undefined) {
        return { ok: false, permanent: true, error: "Telegram chat not linked" };
      }
      try {
        await deps.sendMessage(target.telegramChatId, formatTelegramText(message));
        return { ok: true };
      } catch (error) {
        if (isTelegramBlockedError(error)) {
          await unlinkTelegramChat(deps.db, target.userId);
          return { ok: false, permanent: true, error: formatError(error) };
        }
        return { ok: false, permanent: false, error: formatError(error) };
      }
    },
  };
}

/** Runs the grammY Telegram bot with long polling until the AbortSignal fires. */
export async function startTelegramBot(deps: TelegramBotDeps): Promise<void> {
  if (deps.signal.aborted) return;

  const bot = new Bot(deps.token);
  bot.command("start", async (context) => {
    const result = await handleTelegramStart(deps.db, {
      chatId: context.chat.id,
      code: context.match,
      chatType: context.chat.type,
      now: deps.now(),
    });
    await context.reply(result.reply);
  });
  bot.command("stop", async (context) => {
    const result = await handleTelegramStop(deps.db, { chatId: context.chat.id });
    await context.reply(result.reply);
  });
  bot.catch((botError) => {
    deps.log.error({ err: botError.error }, "telegram bot handler error");
  });

  const onAbort = () => {
    // fire-and-forget: grammY stop() resolves the bot.start() promise cleanly
    void bot.stop();
  };
  deps.signal.addEventListener("abort", onAbort, { once: true });
  try {
    await bot.start({
      onStart: () => {
        deps.log.info({}, "telegram bot polling started");
      },
    });
  } finally {
    deps.signal.removeEventListener("abort", onAbort);
  }
}

/** Runs the Telegram bot without letting startup/polling failures tear down other worker loops. */
export async function runTelegramBotSafely(
  start: () => Promise<void>,
  log: WorkerLogger,
): Promise<void> {
  try {
    await start();
  } catch (error) {
    log.error({ err: error }, "telegram bot stopped due to error; other worker loops continue");
  }
}
