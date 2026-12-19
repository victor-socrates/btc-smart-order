import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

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
