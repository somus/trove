// What build.ts and run.ts both know about the photos.

/** The day a photo is dated: spread over 2022 to 2025 by the number in its name, at noon so no time zone moves it into another year. */
export function photoDay(file: string): Date {
  const n = Number.parseInt(file, 10)
  return new Date(Date.UTC(2022 + (n % 4), Math.floor(n / 4) % 12, 1 + (Math.floor(n / 48) % 28), 12))
}
