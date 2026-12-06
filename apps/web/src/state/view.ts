// What is open on screen, for the chat's conversation context. A leaf module: person.ts and city.ts register their open views here, and
// store.ts reads them, so store.ts never imports those stores (which import it).
export const viewClock = { at: 0 };

export const openView: { person: () => string | null; event: () => string | null } = { person: () => null, event: () => null };
