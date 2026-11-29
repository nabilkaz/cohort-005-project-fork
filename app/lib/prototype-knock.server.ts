// PROTOTYPE — server-only half of the Knock spike (issue #17). Throwaway.
// Kept in a .server file so none of this (process.env, the Node SDK) reaches the browser bundle.
import Knock, { signUserToken } from "@knocklabs/node";

// Finding to record: does `react-router dev` put .env into process.env?
export const envLoadedByDevServer = Boolean(process.env.KNOCK_API_KEY);
if (!envLoadedByDevServer) process.loadEnvFile(".env");

export const knock = new Knock();
export { signUserToken };
