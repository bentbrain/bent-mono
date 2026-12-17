import type { ExportedHandler } from '@cloudflare/workers-types';
import handler, {
  createScheduledHandler,
  PluginBridge,
} from '@emdash-cms/cloudflare/worker';

import { runCategoryIconJobs } from './lib/category-icon-jobs';
import { deferPublicVideoMetadata } from './lib/public-video-html';
import { isKnownProbe } from './lib/request-guard';

declare const Response: typeof import('@cloudflare/workers-types').Response;

export { PluginBridge };
const cmsScheduled = createScheduledHandler();

export default {
  ...handler,
  async fetch(request, env, ctx) {
    if (isKnownProbe(new URL(request.url).pathname))
      return new Response(null, {
        status: 404,
        headers: { 'Cache-Control': 'no-store' },
      });
    // The CMS handler is typed with the global Fetch classes; workerd uses the
    // same classes at runtime.
    if (!(request instanceof globalThis.Request))
      throw new Error('Fetch request required');
    const response = await handler.fetch(request, env, ctx);
    if (!(response instanceof Response))
      throw new Error('Fetch response required');
    return deferPublicVideoMetadata(response);
  },
  async scheduled(controller, env, ctx) {
    await cmsScheduled(controller, env, ctx);
    ctx.waitUntil(runCategoryIconJobs(env));
  },
} satisfies ExportedHandler<Cloudflare.Env>;
