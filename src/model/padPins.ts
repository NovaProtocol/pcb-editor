// A project part's pins are numbered by the pad each sits on (`CustomPartSpec.pins`), so putting a pin on another pad is a
// change of numbers. The part editor's pad table does it pad by pad (issue #230): the user picks the pin a pad carries.

/**
 * The pins with pin `pin` (by its number) moved onto pad `pad`: the pin that was on that pad takes the moved pin's old
 * number, so every pad keeps one pin and nothing is lost. Pads shared through `padAlias` name pads, not pins, and stay.
 */
export function movePinToPad<P extends { number: string }>(pins: P[], pad: string, pin: string): P[] {
  if (pad === pin || !pins.some((p) => p.number === pin)) return pins
  return pins.map((p) => (p.number === pin ? { ...p, number: pad } : p.number === pad ? { ...p, number: pin } : p))
}
