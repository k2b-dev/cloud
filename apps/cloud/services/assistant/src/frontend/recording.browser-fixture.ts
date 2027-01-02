/** A steady tone in place of a microphone. The real recorder still encodes and uploads a WAV. */
export const installTestMicrophone = () => {
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async () => {
        const context = new AudioContext();
        const tone = context.createOscillator();
        const output = context.createMediaStreamDestination();
        tone.connect(output);
        tone.start();
        return output.stream;
      },
      enumerateDevices: () => Promise.resolve([]),
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  });
};

/** A recording as Core lists it and answers its upload: only the address of the one recording has the text. */
export const withoutText = <T extends { text: unknown }>({ text: _text, ...recording }: T): Omit<T, "text"> => recording;
