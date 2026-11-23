import fastifySwagger from "@fastify/swagger";
import type { DB } from "@gemtrade/db";
import Fastify, { type FastifyInstance } from "fastify";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import type { Kysely } from "kysely";

import { marketRoutes } from "./market/routes.js";
import { notFoundProblem, PROBLEM_CONTENT_TYPE, toProblem } from "./problem.js";

export const API_PREFIX = "/api/v1";

const SERVER_ERROR_STATUS = 500;

export interface AppDeps {
  readonly db: Kysely<DB>;
}

export interface AppOptions {
  readonly logger?: boolean;
}

export function buildApp(deps: AppDeps, options: AppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.setErrorHandler(async (error, request, reply) => {
    const problem = toProblem(error);
    if (problem.status >= SERVER_ERROR_STATUS) request.log.error({ err: error }, "unhandled error");
    return reply.code(problem.status).type(PROBLEM_CONTENT_TYPE).send(problem);
  });

  app.setNotFoundHandler(async (request, reply) => {
    const problem = notFoundProblem(request.method, request.url);
    return reply.code(problem.status).type(PROBLEM_CONTENT_TYPE).send(problem);
  });

  app.register(fastifySwagger, {
    openapi: {
      info: { title: "GemTrade API", version: "1.0.0" },
    },
    transform: jsonSchemaTransform,
  });

  app.register(marketRoutes, { prefix: API_PREFIX, db: deps.db });

  app.get(`${API_PREFIX}/openapi.json`, { schema: { hide: true } }, async () => app.swagger());

  return app;
}
