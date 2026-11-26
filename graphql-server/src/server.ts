import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import http from 'http';
import type { ValidationRule } from 'graphql';
import { ApolloServer } from '@apollo/server';
import { expressMiddleware } from '@as-integrations/express5';

import { depthLimit } from './graphql/validators/depth-limit.js';
import { requiredFields } from './graphql/validators/required-fields.js';
import { createComplexityLimitRule } from './graphql/validators/complexity-cost/index.js';
import { ApolloServerPluginLandingPageDisabled } from "@apollo/server/plugin/disabled";
import { ApolloServerPluginDrainHttpServer } from '@apollo/server/plugin/drainHttpServer';
import { inkverseWebsiteUrl } from '@inkverse/public/utils';

import { typeDefs, resolvers } from './graphql/index.js';
import { errorMessageToJsonError, graphqlFormatError } from './graphql/error.js';
import workerRouter from './routes/worker.js';
import { createAuthContext } from './middleware/auth.js';
import authRouter from './routes/auth.js';
import hostingProviderRouter from './routes/hosting-provider.js';
import claimCreatorRouter from './routes/claim-creator.js';

const PORT = 3010;
const QUERY_MAX_DEPTH = 5;

const corsOptions = {
  origin: "*",
  methods: "GET,HEAD,POST,OPTIONS",
  credentials: true,
  optionsSuccessStatus: 204,
  maxAge: 3600,
};

const authCorsOptions = {
  origin: inkverseWebsiteUrl,
  methods: "GET,HEAD,POST,OPTIONS",
  credentials: true,
  optionsSuccessStatus: 204,
  maxAge: 3600,
};

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);

  const server = new ApolloServer({
    typeDefs,
    resolvers,
    plugins: [
      ApolloServerPluginLandingPageDisabled(),
      ApolloServerPluginDrainHttpServer({ httpServer }),
    ],
    introspection: true,
    csrfPrevention: false,
    persistedQueries: false,
    validationRules: [
      depthLimit(QUERY_MAX_DEPTH) as ValidationRule,
      createComplexityLimitRule(5000, {
        scalarCost: 1,
        objectCost: 18, 
        listFactor: 12,
        introspectionListFactor: 1,
        // onCost: (cost: number) => {
        //   console.log('cost', cost);
        // }
      } as any) as ValidationRule,
      requiredFields() as ValidationRule,
    ],
    formatError: graphqlFormatError as any,
    // We register our own handler below. Apollo's default one stops the server
    // and then re-sends the signal to itself, which a PID 1 process in Docker
    // ignores, so the task hung until ECS sent SIGKILL.
    stopOnTerminationSignals: false,
  });

  await server.start();

  const graphqlPath = '/api/graphql';

  app.use(
    graphqlPath,
    cors(corsOptions),
    express.urlencoded({ extended: false }),
    express.json(),
    expressMiddleware(server, {
      context: async ({ req }) => {
        // Use the auth middleware to create context with user if authenticated
        return createAuthContext(req as Request);
      },
    }),
  );

  // setUpLogger();
  // setUpClient();

  app.get('/api', (req, res) => {
    res.send('😁')
  });

  app.use('/api/worker', workerRouter);
  app.use('/api/auth', cors(authCorsOptions), authRouter);
  app.use('/api/hosting-provider', hostingProviderRouter);
  app.use('/api/claim-creator', cors(authCorsOptions), claimCreatorRouter);

  app.use((error: any, req: Request, res: Response, next: NextFunction) => {
    return errorMessageToJsonError(res, error)
  });

  httpServer.listen({ port: PORT }, () => {
    console.log(`🚀 Server ready at http://localhost:${PORT}${graphqlPath}`);
  });

  // server.stop() drains the HTTP server (ApolloServerPluginDrainHttpServer),
  // then we exit explicitly so open DB pool handles can't keep the process alive.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, async () => {
      console.log(`${signal} received, shutting down`);
      try {
        await server.stop();
        process.exit(0);
      } catch (error) {
        console.error('Error during shutdown', error);
        process.exit(1);
      }
    });
  }

  return { server, app };
}

startServer()
