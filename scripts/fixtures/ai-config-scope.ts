/**
 * The request scope `defineApp` mounts in every app (`define-app.ai-config-scope.test.ts` holds it there), for a test
 * that mounts an app's page without `defineApp` and measures what a request costs in the running app.
 */
export { aiConfigRequestScope } from "../../packages/cloud/src/ai/config-reads";
