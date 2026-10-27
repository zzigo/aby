import { z } from 'zod';
import { api, jsonBody } from '$lib/server/errors';
import { captureOwnerFor, createCaptureFromYoutube } from '$lib/server/analysis-captures';
import type { RequestHandler } from './$types';

const Body = z.object({ url: z.string().trim().min(1).max(500), label: z.string().max(200).optional() });

export const POST: RequestHandler = (event) => api('analysis.captures.youtube', async () => {
  const input = Body.parse(await jsonBody(event));
  return Response.json({ capture: await createCaptureFromYoutube(captureOwnerFor(event), input) }, { status: 202 });
});
