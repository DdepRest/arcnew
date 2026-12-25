import type { FileAttachment } from '../../../../shared/types/models/chat';

export const readFileAsText = (file: File): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsText(file);
  });
};

export const readFileAsDataURL = (file: File): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
};

export const readSelectedFilesAsAttachments = async (
  fileList: FileList | File[],
  maxTextBytes = 2 * 1024 * 1024
): Promise<FileAttachment[]> => {
  const result: FileAttachment[] = [];

  for (let i = 0; i < fileList.length; i++) {
    const file = fileList[i];
    if (!file) continue;

    const attachment: FileAttachment = {
      name: file.name,
      size: file.size,
      type: file.type
    };

    if (file.type.startsWith('image/')) {
      attachment.dataUrl = await readFileAsDataURL(file);
    } else if (file.size <= maxTextBytes) {
      try {
        attachment.content = await readFileAsText(file);
      } catch (e) {
        console.warn('[A.R.C] Handled silent error:', e);
      }
    }

    result.push(attachment);
  }

  return result;
};
