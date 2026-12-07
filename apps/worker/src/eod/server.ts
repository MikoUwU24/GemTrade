import {
  type InternalJobName,
  internalJobNameSchema,
  internalJobRequestSchema,
  internalJobResultSchema,
  problemSchema,
} from "@gemtrade/contracts";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";

import type { WorkerLogger } from "../publish.js";
import type { EodJob, EodJobRegistry } from "./jobs.js";
import { tokensMatch } from "./token.js";

export const JOBS_HEALTH_PATH = "/healthz";
const BEARER_PREFIX = "Bearer ";
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHENTICATED = 401;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_INTERNAL = 500;
const NS_PER_SECOND = 1_000_000_000;

function sendProblem(
  reply: FastifyReply,
  input: { readonly status: number; readonly code: string; readonly detail: string },
) {
  return reply.code(input.status).type("application/problem+json").send({
    type: "about:blank",
    title: input.code,
    status: input.status,
    code: input.code,
    detail: input.detail,
  });
}

function extractBearer(header: string | undefined): string | undefined {
  if (header === undefined || !header.startsWith(BEARER_PREFIX)) return undefined;
  return header.slice(BEARER_PREFIX.length);
}

async function runGuardedJob(
  input: {
    readonly name: InternalJobName;
    readonly job: EodJob;
    readonly tradingDate: string;
    readonly inFlight: Set<InternalJobName>;
    readonly log: WorkerLogger;
    readonly onJobDuration?: (job: InternalJobName, durationSeconds: number) => void;
  },
  reply: FastifyReply,
) {
  const { name, job, tradingDate, inFlight, log, onJobDuration } = input;
  inFlight.add(name);
  const startedAt = Date.now();
  const startedNs = process.hrtime.bigint();
  try {
    const result = await job(tradingDate);
    log.info(
      { job: name, tradingDate, status: result.status, rows: result.rows, ms: Date.now() - startedAt },
      "eod job finished",
    );
    return reply.code(HTTP_OK).send(result);
  } catch (error) {
    log.error({ job: name, tradingDate, err: error }, "eod job failed");
    return sendProblem(reply, {
      status: HTTP_INTERNAL,
      code: "INTERNAL",
      detail: `Job ${name} failed unexpectedly.`,
    });
  } finally {
    inFlight.delete(name);
    onJobDuration?.(name, Number(process.hrtime.bigint() - startedNs) / NS_PER_SECOND);
  }
}

function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, _request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      return sendProblem(reply, {
        status: HTTP_BAD_REQUEST,
        code: "VALIDATION_FAILED",
        detail: "Invalid job request payload.",
      });
    }
    return sendProblem(reply, {
      status: HTTP_INTERNAL,
      code: "INTERNAL",
      detail: "Unexpected internal error.",
    });
  });
}

function registerJobPostRoute(
  app: FastifyInstance,
  input: {
    readonly jobs: EodJobRegistry;
    readonly token: string;
    readonly log: WorkerLogger;
    readonly onJobDuration?: (job: InternalJobName, durationSeconds: number) => void;
  },
): void {
  const inFlight = new Set<InternalJobName>();
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.post(
    "/internal/jobs/:name",
    {
      onRequest: async (request, reply) => {
        const provided = extractBearer(request.headers.authorization);
        if (!tokensMatch(input.token, provided)) {
          return sendProblem(reply, { status: HTTP_UNAUTHENTICATED, code: "UNAUTHENTICATED", detail: "Missing or invalid bearer token." });
        }
      },
      schema: {
        body: internalJobRequestSchema,
        response: { [HTTP_OK]: internalJobResultSchema, [HTTP_BAD_REQUEST]: problemSchema },
      },
    },
    async (request, reply) => {
      const rawName = (request.params as { readonly name: string }).name;
      const parsedName = internalJobNameSchema.safeParse(rawName);
      if (!parsedName.success) {
        return sendProblem(reply, { status: HTTP_NOT_FOUND, code: "NOT_FOUND", detail: `Unknown job ${rawName}.` });
      }
      const name = parsedName.data;
      if (inFlight.has(name)) {
        return sendProblem(reply, { status: HTTP_CONFLICT, code: "JOB_ALREADY_RUNNING", detail: `Job ${name} is already running.` });
      }
      return runGuardedJob(
        { name, job: input.jobs[name], tradingDate: request.body.tradingDate, inFlight, log: input.log, onJobDuration: input.onJobDuration },
        reply,
      );
    },
  );
}

export function buildJobsServer(input: {
  readonly jobs: EodJobRegistry;
  readonly token: string;
  readonly log: WorkerLogger;
  readonly onJobDuration?: (job: InternalJobName, durationSeconds: number) => void;
}): FastifyInstance {
  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandler(app);
  app.get(JOBS_HEALTH_PATH, async () => ({ ok: true }));
  registerJobPostRoute(app, input);
  return app;
}
