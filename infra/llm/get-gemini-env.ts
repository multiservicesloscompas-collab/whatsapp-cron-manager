export interface GeminiEnv {
  apiKey: string;
}

export const getGeminiEnv = (): GeminiEnv => ({
  apiKey: Deno.env.get("GEMINI_API_KEY") || "",
});
