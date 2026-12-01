import { BRAND } from "@cucabot/contract";

/** Hidden HTML markers let the bot find and update its own comments. */
export const marker = (name: string): string => `<!-- ${BRAND.commentMarker}:${name} -->`;

export const withMarker = (name: string, body: string): string => `${marker(name)}\n${body}`;

export const hasMarker = (name: string, body: string): boolean => body.includes(marker(name));
