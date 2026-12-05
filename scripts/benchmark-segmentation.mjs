import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
// Node 24 原生运行 TypeScript，仅补齐项目中无扩展名的本地 import；不启动服务或浏览器。
registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith('.') && context.parentURL?.endsWith('.ts')) {
    const candidate = new URL(`${specifier}.ts`, context.parentURL);
    if (existsSync(candidate)) return next(candidate.href, context);
  }
  return next(specifier, context);
} });
const { benchmark } = await import('./segmentation-benchmark.ts');
await benchmark();
