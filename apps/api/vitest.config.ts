import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 20_000,
    // Never let a test inherit a real database, broker or key from a local .env file.
    env: { NODE_ENV: 'test', MONGODB_URI: 'mongodb://127.0.0.1:1/none', MQTT_BROKER_URL: '', GEMINI_API_KEY: '' },
  },
});
