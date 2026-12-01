/** Hidden HTML markers let cucabot find and update its own comments. */
export const marker = (name: string): string => `<!-- cucabot:${name} -->`;

export const withMarker = (name: string, body: string): string => `${marker(name)}\n${body}`;

export const hasMarker = (name: string, body: string): boolean => body.includes(marker(name));
