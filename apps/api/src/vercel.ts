// Entry point of the API as one Vercel Function. The deploy script bundles this file.
import { handle } from "hono/vercel";
import { app } from "./app.js";

const handler = handle(app);

export const GET = handler;
export const POST = handler;
