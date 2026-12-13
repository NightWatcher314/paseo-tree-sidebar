// Brand tint colors for provider icons rendered by Paseo's native <ProviderIcon>.
// Unlisted providers keep the theme's muted foreground color.

export const PROVIDER_COLORS: Readonly<Record<string, string>> = {
  claude: "#d97757",
  anthropic: "#d97757",
  antigravity: "#3186ff",
  agy: "#3186ff",
  gemini: "#4285f4",
};

/**
 * Brand tint color for a provider id (matching custom profile prefixes such as `"claude-pb1"`
 * or `"gemini-2.5"`), or null to use the theme's muted foreground.
 */
export function providerColor(provider: string): string | null {
  const id = provider.toLowerCase().trim();
  if (!id) return null;
  if (PROVIDER_COLORS[id]) return PROVIDER_COLORS[id];
  const first = id.split(/[-_/.:\s]+/).find(Boolean);
  return first ? (PROVIDER_COLORS[first] ?? null) : null;
}
