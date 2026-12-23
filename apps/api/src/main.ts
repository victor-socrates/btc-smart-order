import { NestFactory } from '@nestjs/core';
import compression from 'compression';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  app.use(
    compression({
      threshold: 1024,
      // SSE 流不能被压缩缓冲
      filter: (req, res) =>
        !req.path.endsWith('/stream') && compression.filter(req, res),
    }),
  );
  app.setGlobalPrefix('api');

  const origins = process.env.CORS_ORIGINS?.trim();
  app.enableCors(
    origins && origins.length > 0
      ? { origin: origins.split(',').map((origin) => origin.trim()) }
      : { origin: true },
  );

  const port = process.env.PORT ?? '5000';
  await app.listen(port);
}

void bootstrap();
