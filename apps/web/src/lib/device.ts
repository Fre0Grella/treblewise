/** A phone or a small tablet: too little to film the board, keep the score and run a video call at once. */
export const isPhone = (): boolean => matchMedia?.('(pointer: coarse) and (max-width: 900px)').matches ?? false;
