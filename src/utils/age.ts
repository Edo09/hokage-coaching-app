/** The youngest client: the stores' forms and the privacy page say adults only. */
export const MIN_AGE = 18;
export const MAX_AGE = 120;

/** The age typed in the onboarding or in Perfil, or null when it can't be saved. */
export function parseAge(text: string): number | null {
  const age = parseInt(text, 10);
  return age >= MIN_AGE && age <= MAX_AGE ? age : null;
}
