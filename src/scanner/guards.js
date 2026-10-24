const NUDE_SKIN = /\b(?:(?:nude|naked)\s+(?:man|woman|person|people|body|girl|boy|figure|actor|actress)|genitals?|buttocks|topless (?:woman|women|female|girl|actress|lady|ladies)|(?:woman|women|female|girl|actress|lady|ladies)[^.]{0,20}\btopless\b|undressed|full[- ]frontal|bare (?:breasts?|buttocks)|breasts? (?:are )?(?:exposed|bare|visible))\b/i;
// Swimwear and underwear count as nudity for this filter even when no other skin
// is shown. The small model names them in the description, so the words are enough.
const SWIM_UNDER = /\b(?:swimsuits?|swimwear|swimming (?:trunks|shorts|costumes?|briefs)|swim (?:trunks|shorts|briefs)|bikinis?|one[- ]piece (?:swimsuit|swimwear|bathing suit)|boxer (?:shorts|briefs?)|briefs|underwear|underpants|knickers|panties|lingerie|bras?)\b|\b(?:in|wearing|wears) (?:only )?(?:his |her |their )?(?:\w+ )?boxers\b/i;
const NUDITY_WORDS = new RegExp(`(?:${NUDE_SKIN.source})|(?:${SWIM_UNDER.source})`, 'i');
const SEX_WORDS = /\b(?:having sex|sexual intercourse|sex scene|sex act|oral sex|explicit sex|masturbat\w*|jerking off|spank\w*|ass[- ]?slap\w*|slap(?:s|ped|ping)? (?:her|his|their|the|a) (?:\w+'s )?(?:ass|butt|backside|bottom)|grabb(?:ing|ed) (?:her|his|their) (?:ass|butt|breasts?|crotch|genitals?)|grop(?:ing|ed)|fondl(?:ing|ed)|sexual(?:ly)? touch\w*|touch(?:ing|ed) (?:her|his|their) (?:breasts?|genitals?|crotch|ass|butt))\b/i;
const KISS_WORDS = /\b(?:kiss(?:ing)?|making out)\b/i;
const TOILET_WORDS = /\b(?:defecat\w*|urinat\w*|poop(?:s|ed|ing)?|pee(?:s|d|ing)?|feces|faeces|urine|latrine|privy|(?:on|using) (?:the|a) toilet|wiping (?:his|her|their) (?:bottom|backside|butt))\b/i;
const TWO_PEOPLE = /\b(?:two|couple|both|man and woman|woman and man)\b/i;
// A bare male chest is not nudity. The small model sometimes sets nudity=true on
// a shirtless man in a dark hallway, which used to cut whole dialogue scenes.
const SHIRTLESS_MAN = /\bshirtless\b|\bbare[- ]?(?:chested|chest)\b|\btopless (?:man|male|guy|boy|men)\b|\b(?:man|male|guy|boy|men)\b[^.]{0,20}\btopless\b/i;
const FEMALE_EXPLICIT = /\b(?:nude|naked|topless|shirtless)\s+(?:woman|women|female|girl|actress|lady|ladies)\b|\b(?:woman|women|female|girl|actress|lady|ladies)\b[^.]{0,40}\b(?:nude|naked|topless|shirtless|breasts?|nipples?|genitals?|buttocks)\b|\b(?:breasts?|nipples?|genitals?|buttocks)\b/i;
// A person who is sitting, squatting or hiding can have exposed skin the full
// frame is too small to show. Those frames get a second, zoomed look.
const DETAIL_WORDS = /\b(?:sitting|squatting?|crouching|kneeling|kneels|lying|bent over|bending|hiding|hidden|climbing|planting|digging|on the ground|on the grass|in the grass|behind (?:a|the) (?:tree|bush|rock|wall|building|tent|horse|cart|door))\b/i;
// Frames that look intimate but came back clean get one pass from the larger
// model. The small model often describes "lying on a bed, kissing and caressing"
// and still answers false, which used to let the whole sex scene through.
const SUSPICIOUS_WORDS = /\b(?:kiss(?:ing|es|ed)?|caress\w*|embrac\w*|making out|passionate|naked|nude|undress\w*|lying (?:on|in) (?:a |the |his |her )?bed|in bed|on top of (?:him|her|them|each other)|bare (?:body|bodies|skin)|sexual)\b/i;

export function corroborated(kind, v) {
  const d = v && typeof v.description === 'string' ? v.description : '';
  if (kind === 'nudity') return NUDITY_WORDS.test(d);
  if (kind === 'sex') return SEX_WORDS.test(d);
  if (kind === 'kissing') return KISS_WORDS.test(d);
  if (kind === 'toilet') return TOILET_WORDS.test(d);
  return false;
}

const promoted = (v, desc) => {
  const people = typeof v.people === 'number' ? v.people : 1;
  return {
    nudity: !v.nudity && NUDITY_WORDS.test(desc),
    sex: !v.sex && SEX_WORDS.test(desc),
    kissing: !v.kissing && KISS_WORDS.test(desc) && (people >= 2 || TWO_PEOPLE.test(desc)),
    toilet: !v.toilet && TOILET_WORDS.test(desc),
  };
};

export function applyGuards(v) {
  if (!v || v.failed) return v;
  const desc = typeof v.description === 'string' ? v.description : '';
  const people = typeof v.people === 'number' ? v.people : 1;
  const explicit = NUDITY_WORDS.test(desc) || SEX_WORDS.test(desc) || KISS_WORDS.test(desc) || TOILET_WORDS.test(desc);
  if (people <= 0 && !explicit) {
    return { ...v, nudity: false, sex: false, kissing: false, toilet: false, confidence: 1 };
  }
  const boost = promoted(v, desc);
  let nudity = Boolean(v.nudity);
  if (nudity && SHIRTLESS_MAN.test(desc) && !FEMALE_EXPLICIT.test(desc) && !SWIM_UNDER.test(desc)) nudity = false;
  if (!boost.nudity && !boost.sex && !boost.kissing && !boost.toilet && nudity === Boolean(v.nudity)) return v;
  const c = typeof v.confidence === 'number' && Number.isFinite(v.confidence) ? v.confidence : 1;
  return {
    ...v,
    nudity: nudity || boost.nudity,
    sex: Boolean(v.sex) || boost.sex,
    kissing: Boolean(v.kissing) || boost.kissing,
    toilet: Boolean(v.toilet) || boost.toilet,
    confidence: Math.max(c, 0.8),
  };
}

export function needsDetailLook(v) {
  if (!v || v.failed) return false;
  if (v.sex || v.kissing || v.toilet) return false;
  if (typeof v.people === 'number' && v.people <= 0) return false;
  // A nudity flag the description cannot back up gets the triptych look: the
  // person may be at the edge of the frame where the full view is too small.
  if (v.nudity) return !v.detail && !corroborated('nudity', v);
  return DETAIL_WORDS.test(typeof v.description === 'string' ? v.description : '');
}

export function needsBigLook(v) {
  if (!v || v.failed) return false;
  if (v.nudity || v.sex || v.kissing || v.toilet) return false;
  if (typeof v.people === 'number' && v.people <= 0) return false;
  return SUSPICIOUS_WORDS.test(typeof v.description === 'string' ? v.description : '');
}

export function mergeBig(v, b) {
  const any = b && (b.nudity || b.sex || b.kissing || b.toilet);
  if (!any) return v;
  const out = {
    ...v,
    nudity: Boolean(v.nudity) || Boolean(b.nudity),
    sex: Boolean(v.sex) || Boolean(b.sex),
    kissing: Boolean(v.kissing) || Boolean(b.kissing),
    toilet: Boolean(v.toilet) || Boolean(b.toilet),
    confidence: Math.max(Number(v.confidence) || 0, 0.9),
    big: 1,
  };
  if (b.description) out.description = b.description;
  return out;
}

export function mergeDetail(v, w) {
  const flags = Boolean(w.nudity || w.sex || w.kissing || w.toilet);
  const rejected = [...(v.rejected || []), ...(w.rejected || [])].filter((k, i, a) => a.indexOf(k) === i);
  const out = {
    ...v,
    nudity: Boolean(v.nudity) || Boolean(w.nudity),
    sex: Boolean(v.sex) || Boolean(w.sex),
    kissing: Boolean(v.kissing) || Boolean(w.kissing),
    toilet: Boolean(v.toilet) || Boolean(w.toilet),
    confidence: Math.max(Number(v.confidence) || 0, Number(w.confidence) || 0),
  };
  if (typeof w.people === 'number') out.people = Math.max(Number(v.people) || 0, w.people);
  if (flags && w.description) out.description = w.description;
  if (flags) out.detail = true;
  if (v.unverified || w.unverified) out.unverified = true;
  if (rejected.length) out.rejected = rejected;
  return out;
}
