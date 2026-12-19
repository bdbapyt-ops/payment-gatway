import express, {
  type ErrorRequestHandler,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import helmet from "helmet";
import { createFirebaseServices } from "./config/firebase.js";
import { createPlatformRouter } from "./routes/platform.js";

type RawBodyRequest = Request & { rawBody?: Buffer };

export function createApp(
  firebase = createFirebaseServices(process.env),
  environment: NodeJS.ProcessEnv = process.env,
) {
  const app = express();

  app.disable("x-powered-by");
  app.use(helmet());
  app.use((request: Request, response: Response, next: NextFunction) => {
    const origin = request.header("Origin");
    const configuredOrigin =
      environment.DASHBOARD_ORIGIN?.trim() ||
      (environment.NODE_ENV === "production" ? "" : "http://localhost:5173");
    if (origin && origin !== configuredOrigin) {
      return response.status(403).json({ error: "origin_not_allowed" });
    }
    if (origin && configuredOrigin) {
      response.setHeader("Access-Control-Allow-Origin", configuredOrigin);
      response.setHeader("Vary", "Origin");
      response.setHeader(
        "Access-Control-Allow-Headers",
        "Authorization, Content-Type, X-API-Key, X-API-Secret",
      );
      response.setHeader(
        "Access-Control-Allow-Methods",
        "GET, POST, PATCH, PUT, DELETE, OPTIONS",
      );
    }
    if (request.method === "OPTIONS") {
      return response.status(204).end();
    }
    return next();
  });
  app.use(
    express.json({
      limit: "64kb",
      verify: (request, _response, buffer) => {
        (request as RawBodyRequest).rawBody = Buffer.from(buffer);
      },
    }),
  );

  app.get("/health", (_request, response) => {
    response.status(200).json({ status: "ok" });
  });

  app.use(
    createPlatformRouter({
      firestore: firebase?.firestore,
      firebaseAuth: firebase?.auth,
      publicBaseUrl: environment.PUBLIC_BASE_URL,
      pairingCodeSecret: environment.PAIRING_CODE_SECRET,
      webhookMasterSecret: environment.WEBHOOK_SIGNING_SECRET,
      allowDevelopmentHttp: environment.NODE_ENV !== "production",
    }),
  );

  const errorHandler: ErrorRequestHandler = (
    error,
    request,
    response,
    next,
  ) => {
    void request;
    void next;
    const bodyError = getBodyParserError(error);
    if (bodyError) {
      return response.status(bodyError.status).json({ error: bodyError.error });
    }
    const errorCode =
      typeof error === "object" && error !== null && "code" in error
        ? String(error.code)
        : "unknown";
    console.error(
      "Unhandled backend request error",
      error instanceof Error ? error.name : "UnknownError",
      errorCode,
    );
    return response.status(500).json({ error: "internal_server_error" });
  };
  app.use(errorHandler);

  return app;
}

function getBodyParserError(
  error: unknown,
): { status: number; error: string } | undefined {
  if (typeof error !== "object" || error === null || !("type" in error)) {
    return undefined;
  }
  switch (error.type) {
    case "entity.parse.failed":
      return { status: 400, error: "invalid_json" };
    case "entity.too.large":
      return { status: 413, error: "request_body_too_large" };
    case "charset.unsupported":
      return { status: 415, error: "unsupported_charset" };
    case "encoding.unsupported":
      return { status: 415, error: "unsupported_content_encoding" };
    default:
      return undefined;
  }
}

export const firebaseServices = createFirebaseServices(process.env);
export const app = createApp(firebaseServices, process.env);
