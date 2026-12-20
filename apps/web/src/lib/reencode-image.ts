const MAX_SIDE_PX = 1920;
const QUALITY = 0.9;

/**
 * Redraws a picked image before upload. Phone photos carry EXIF data such as the GPS position, and a
 * redraw keeps only the pixels. The server cannot do this without an image library.
 */
export async function reencodeImage(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE_PX / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("This browser gives no 2D canvas, so image metadata cannot be removed; upload refused.");
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, file.type, QUALITY);
  });
  if (blob === null) throw new Error(`The browser could not encode the image as ${file.type}.`);
  // blob.type, not file.type: a browser without a WebP encoder answers PNG, and the API compares type and bytes.
  return new File([blob], file.name, { type: blob.type });
}
