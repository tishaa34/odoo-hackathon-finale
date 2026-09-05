import express, { type Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import { env } from './config/env';
import { logger } from './config/logger';
import { requestContext } from './common/middleware/request-context';
import { errorHandler, notFoundHandler } from './common/middleware/error-handler';
import swaggerUi from 'swagger-ui-express';
import { registerRoutes } from './routes';
import { openapiDocument } from './docs/openapi';

export function createApp(): Express {
  const app = express();

  // Behind a load balancer the client IP arrives in X-Forwarded-For; needed for
  // accurate rate limiting and audit records.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(helmet());
  app.use(
    cors({
      origin: (origin, callback) => {
        // Non-browser clients (curl, server-to-server) send no Origin.
        if (!origin || env.corsOrigins.includes(origin)) return callback(null, true);
        return callback(new Error('Origin not allowed by CORS policy.'));
      },
      credentials: true,
    }),
  );

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));
  app.use(requestContext);

  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as { id?: string }).id ?? '',
      autoLogging: { ignore: (req) => req.url === '/health' },
      customLogLevel: (_req, res, err) => {
        if (err || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        return 'info';
      },
    }),
  );

  app.get('/health', (_req, res) => {
    res.json({ success: true, data: { status: 'ok', service: 'dealflow360-api', time: new Date().toISOString() } });
  });

  // API documentation. Helmet's default CSP blocks Swagger UI's inline
  // styles, so it is relaxed for this route only.
  app.get('/docs/openapi.json', (_req, res) => res.json(openapiDocument));
  app.use(
    '/docs',
    helmet({ contentSecurityPolicy: false }),
    swaggerUi.serve,
    swaggerUi.setup(openapiDocument, {
      customSiteTitle: 'DealFlow360 API',
      swaggerOptions: { persistAuthorization: true, docExpansion: 'none' },
    }),
  );

  registerRoutes(app);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
