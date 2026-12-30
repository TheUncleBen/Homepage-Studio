export const changedElsewhere = (name, rest) =>
  `${rest ? `Saved, except “${name}”. Someone else changed it` : `Not saved. Someone else changed “${name}”`} while this page was open. It now shows their value. Change it again if you still want yours.`;
