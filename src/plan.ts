import type { Limit, Provider } from "./types.ts";

/** The time, with the day when that is not today. */
export const timeOf = (at: number) =>
  new Date(at).toLocaleString([], { hour: "2-digit", minute: "2-digit", ...(new Date(at).toDateString() === new Date().toDateString() ? {} : { weekday: "short" }) });

const nameOf = (minutes: number) => ({ 10_080: "Week", 1440: "Day" })[minutes] ?? (minutes % 60 ? `${minutes} minutes` : `${minutes / 60} hours`);

/** What is left of a plan. */
export interface Left {
  /** For the limit that ends first, in whole percent. It is 0 only when nothing is left. */
  percent: number;
  /** Every limit, for a person. */
  about: string;
}

/** Asks a tool what is left of the person's plan. Gives nothing if there is no plan with limits, or if this version of the tool can't say. */
export const askWhatIsLeft = async ({ limits }: Provider, env?: NodeJS.ProcessEnv): Promise<Left | undefined> =>
  leftOf((await limits?.(env).catch(() => [])) ?? []);

export function leftOf(limits: Limit[]): Left | undefined {
  if (limits.length === 0) return undefined;
  const left = limits.map(({ used }) => (used >= 1 ? 0 : Math.min(100, Math.max(1, Math.round((1 - used) * 100)))));
  const about = limits.map(({ minutes, until }, index) => `${nameOf(minutes)}: ${left[index]}% left${until ? ` until ${timeOf(Date.parse(until))}` : ""}.`);
  return { percent: Math.min(...left), about: about.join(" ") };
}
