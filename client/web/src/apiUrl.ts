/** Production builds always set VITE_API_URL: vite.config.ts stops the build without it. */
export const API_URL: string = import.meta.env.VITE_API_URL || "http://localhost:5001/api/v1";
