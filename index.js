import app from './src/app.js';
import { env } from './src/config/env.js';

// Locally we listen on a port; on Vercel the exported app is used as a serverless function.
if (!process.env.VERCEL) {
  app.listen(env.PORT, () => console.log(`CaterPro API running on http://localhost:${env.PORT}`));
}

export default app;
