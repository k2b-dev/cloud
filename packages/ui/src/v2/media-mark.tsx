/**
 * Only a mark with a video loads this code. A src in the server markup would start a request that a remounted
 * island cancels and repeats, which can also stall GStreamer in WebKit. Skip a row recycled during the import.
 */
export const loadFrame = (element: HTMLVideoElement, address: string, shown: () => void, failed: () => void) => {
  if (!element.isConnected) return;
  element.preload = "metadata";
  element.muted = true;
  element.playsInline = true;
  element.onloadeddata = shown;
  element.onerror = failed;
  // A media fragment just past the start also gives Safari a still without playing the video.
  element.src = `${address}#t=0.001`;
};
