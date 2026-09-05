/**
 * Test environment. Loaded before any module that reads process.env, so the
 * application picks up the test database rather than the development one.
 */
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'test-only-secret-value-that-is-at-least-32-chars-long';
process.env.LOG_LEVEL = 'silent';
process.env.BCRYPT_ROUNDS = '10';
