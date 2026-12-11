import { journalResponseSchema, orderNoteBodySchema, orderNoteSchema, problemSchema, type JournalResponse } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { buildRoundTrips, summarizeTrades, tradingDateOf } from "@gemtrade/trading-core";
import type { LockedAccount } from "@gemtrade/trading-store";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireVerifiedUser } from "../auth/session.js";
import { ProblemError } from "../problem.js";
import { requireOwnedAccount } from "../trading/owned-account.js";
import { readExportsLeft } from "./export-quota.js";
import { loadJournalFills, loadNonTradingDates, loadNoteTags, listOrderNotes, saveOrderNote } from "./queries.js";
import { createSessionCounter } from "./sessions.js";

export interface JournalRoutesOptions {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly clock: () => Date;
}

const HTTP_NOT_FOUND = 404;
const accountParamsSchema = z.object({ accountId: z.uuid() });
const noteParamsSchema = z.object({ accountId: z.uuid(), orderId: z.uuid() });

async function loadJournal(options: JournalRoutesOptions, input: { readonly account: LockedAccount; readonly userId: string }): Promise<JournalResponse> {
  const { db, redis, clock } = options;
  const { account, userId } = input;
  const now = clock();
  const [fills, tagsByOrder, notes, exportsLeftToday] = await Promise.all([
    loadJournalFills(db, account.id), loadNoteTags(db, account.id), listOrderNotes(db, account.id), readExportsLeft(redis, { userId, now }),
  ]);
  const firstDate = fills[0]?.tradingDate ?? tradingDateOf(now);
  const nonTradingDates = await loadNonTradingDates(db, { from: firstDate, to: tradingDateOf(now) });
  const { trips, openTrips } = buildRoundTrips(fills, {
    accountKind: account.kind === "derivatives" ? "derivatives" : "base", sessionsBetween: createSessionCounter(nonTradingDates), tagsByOrder,
  });
  return { accountId: account.id, trips, openTrips, summary: summarizeTrades(trips), notes, exportsLeftToday };
}

export const journalRoutes: FastifyPluginAsyncZod<JournalRoutesOptions> = async (app, options) => {
  app.get("/accounts/:accountId/journal", {
    preValidation: requireVerifiedUser,
    schema: { params: accountParamsSchema, response: { 200: journalResponseSchema, 404: problemSchema } },
  }, async (request) => {
    const userId = request.auth!.userId;
    const account = await requireOwnedAccount(options.db, request.params.accountId, userId);
    return loadJournal(options, { account, userId });
  });

  app.put("/accounts/:accountId/orders/:orderId/note", {
    preValidation: requireVerifiedUser,
    schema: { params: noteParamsSchema, body: orderNoteBodySchema, response: { 200: orderNoteSchema, 404: problemSchema } },
  }, async (request) => {
    const { accountId, orderId } = request.params;
    const account = await requireOwnedAccount(options.db, accountId, request.auth!.userId);
    const note = await saveOrderNote(options.db, { accountId: account.id, orderId, note: request.body, now: options.clock() });
    if (note === undefined) throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", `Order ${orderId} not found.`);
    return note;
  });
};
