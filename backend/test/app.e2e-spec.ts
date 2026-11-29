import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';

// These routes must answer without a database or a model: the connection pool
// is lazy and nothing here reaches the search or the LLM.
process.env.DATABASE_URL ??= 'postgres://test:test@localhost:5433/test';

describe('HTTP application (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    const { AppModule } = await import('../src/app.module.js');
    const { configureApp } = await import('../src/app.setup.js');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /health answers without touching the database', () => {
    return request(app.getHttpServer())
      .get('/health')
      .expect(200)
      .expect({ status: 'ok' });
  });

  it('GET / serves the web page', async () => {
    const response = await request(app.getHttpServer()).get('/').expect(200);

    expect(response.headers['content-type']).toMatch(/text\/html/);
    expect(response.text).toContain('<title>SciFact Claim Checker</title>');
    expect(response.text).toContain('id="claim-form"');
  });

  it('GET /app.js and /styles.css serve the page assets', async () => {
    const script = await request(app.getHttpServer())
      .get('/app.js')
      .expect(200);
    expect(script.text).toContain("fetch('/api/check'");

    await request(app.getHttpServer())
      .get('/styles.css')
      .expect(200)
      .expect('content-type', /text\/css/);
  });

  it('POST /api/check rejects a claim that is too short with 400', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/check')
      .send({ claim: 'short' })
      .expect(400);

    expect(response.body.message).toEqual([
      expect.stringContaining('claim: Too small'),
    ]);
  });

  it('POST /api/check rejects a request without a claim with 400', () => {
    return request(app.getHttpServer()).post('/api/check').send({}).expect(400);
  });
});
