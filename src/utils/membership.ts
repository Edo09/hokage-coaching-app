/**
 * Whether the membership card says «Contacta a tu coach para renovar». A
 * membership is paid to the coach, and neither store lets an app that sells
 * subscriptions send people to pay elsewhere: only the web version says it.
 */
export function showsRenewHint(os: string, ending: boolean): boolean {
  return os === "web" && ending;
}
