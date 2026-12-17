export type ImageSource = 'camera' | 'album';

export type ImagePickErrorCode =
  | 'CANCELLED'
  | 'AUTH_DENIED'
  | 'TOO_LARGE'
  | 'UNSUPPORTED_FORMAT'
  | 'NO_FILE'
  | 'PICK_FAILED';

export interface PickedImage {
  path: string;
  size: number;
  source: ImageSource;
  width?: number;
  height?: number;
}

export class ImagePickError extends Error {
  code: ImagePickErrorCode;

  constructor(code: ImagePickErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
// 本地保留源图，上传时才按接口限制处理。
const MAX_SOURCE_IMAGE_BYTES = 20 * 1024 * 1024;
const ALLOWED_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp'];

let pendingImage: PickedImage | null = null;

function extensionOf(filePath: string): string {
  const name = filePath.split('/').pop() || '';
  const index = name.lastIndexOf('.');
  return index >= 0 ? name.slice(index + 1).toLowerCase() : '';
}

function classifyFailure(errMsg: string): ImagePickError {
  if (/cancel/i.test(errMsg)) {
    return new ImagePickError('CANCELLED', '已取消选择图片');
  }
  if (/auth|deny|permission|privacy/i.test(errMsg)) {
    return new ImagePickError(
      'AUTH_DENIED',
      '需要相机或相册权限，请授权后重试',
    );
  }
  return new ImagePickError('PICK_FAILED', '无法选择图片，请重试或改用粘贴文字');
}

function validatePickedImage(
  path: string,
  source: ImageSource,
  size: number,
): PickedImage {
  if (!path) {
    throw new ImagePickError('NO_FILE', '没有拿到图片，请重试');
  }
  if (!size || size <= 0) {
    throw new ImagePickError('NO_FILE', '无法读取图片，请重试');
  }
  if (size > MAX_SOURCE_IMAGE_BYTES) {
    throw new ImagePickError('TOO_LARGE', '图片超过 20MB，请选择较小的原图');
  }

  const extension = extensionOf(path);
  if (extension && !ALLOWED_EXTENSIONS.includes(extension)) {
    throw new ImagePickError(
      'UNSUPPORTED_FORMAT',
      '只支持 JPG、PNG、WEBP 图片',
    );
  }

  return { path, size, source };
}

/** 读取临时文件大小并校验，供小程序内相机拍照后使用。 */
export function inspectPickedImage(
  path: string,
  source: ImageSource,
): Promise<PickedImage> {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().getFileInfo({
      filePath: path,
      success: (res) => {
        try {
          resolve(validatePickedImage(path, source, res.size));
        } catch (error) {
          reject(error);
        }
      },
      fail: () => {
        reject(new ImagePickError('NO_FILE', '无法读取图片，请重试'));
      },
    });
  });
}

export type OcrImagePurpose = 'overview' | 'nutrition' | 'label';
/** 整图定位与局部读数分开配置，便于用同一张样本比较不同分辨率。 */
export const OVERVIEW_MAX_LONG_SIDE = 1280;
export const LABEL_MAX_LONG_SIDE = 1920;
export const NUTRITION_MAX_LONG_SIDE = 1920;

function getImageSize(path: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    wx.getImageInfo({
      src: path,
      success: (res) => resolve({ width: res.width, height: res.height }),
      fail: () => reject(new Error('IMAGE_INFO_FAILED')),
    });
  });
}

function compressToSize(
  path: string,
  width: number,
  height: number,
  quality: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    wx.compressImage({
      src: path,
      quality,
      compressedWidth: width,
      compressedHeight: height,
      success: (res) => resolve(res.tempFilePath),
      fail: () => reject(new Error('COMPRESS_FAILED')),
    });
  });
}

function fileSizeOf(path: string): number {
  try {
    const stats = wx.getFileSystemManager().statSync(path);
    if (!stats || Array.isArray(stats)) return 0;
    return stats.size || 0;
  } catch (error) {
    return 0;
  }
}

/**
 * 整图用于定位，局部图用于读数，两者采用独立分辨率预算。
 * 压缩仍可能影响小字；不承诺在云函数超时限制内一定完成。
 */
export async function prepareImageForOcr(
  image: PickedImage,
  purpose: OcrImagePurpose = 'overview',
): Promise<PickedImage> {
  let size: { width: number; height: number };
  try {
    size = await getImageSize(image.path);
  } catch (error) {
    if (image.size > MAX_IMAGE_BYTES) throw error;
    return image;
  }

  const longSide = Math.max(size.width, size.height);
  const maxLongSide = purpose === 'nutrition' ? NUTRITION_MAX_LONG_SIDE :
    purpose === 'label' ? LABEL_MAX_LONG_SIDE : OVERVIEW_MAX_LONG_SIDE;
  if (!longSide || (longSide <= maxLongSide && image.size <= MAX_IMAGE_BYTES)) return { ...image, ...size };

  const ratio = Math.min(1, maxLongSide / longSide);
  const width = Math.max(1, Math.round(size.width * ratio));
  const height = Math.max(1, Math.round(size.height * ratio));

  try {
    const path = await compressToSize(image.path, width, height, purpose === 'overview' ? 90 : 95);
    const compressedSize = fileSizeOf(path);
    if (!compressedSize || compressedSize > MAX_IMAGE_BYTES) {
      throw new ImagePickError('TOO_LARGE', '图片处理后仍超过5MB，请选择较小的图片');
    }
    return { path, size: compressedSize, source: image.source, width, height };
  } catch (error) {
    if (purpose === 'label') return prepareImageForOcr(image, 'overview');
    if (image.size > MAX_IMAGE_BYTES) throw error;
    return { ...image, ...size };
  }
}

export function chooseImage(source: ImageSource): Promise<PickedImage> {
  return new Promise((resolve, reject) => {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: [source],
      sizeType: ['original'],
      success: (res) => {
        const file = res.tempFiles && res.tempFiles[0];
        if (!file || !file.tempFilePath) {
          reject(new ImagePickError('NO_FILE', '没有拿到图片，请重试'));
          return;
        }

        const size = typeof file.size === 'number' ? file.size : 0;
        if (size > 0) {
          try {
            resolve(validatePickedImage(file.tempFilePath, source, size));
          } catch (error) {
            reject(error);
          }
          return;
        }

        inspectPickedImage(file.tempFilePath, source).then(resolve).catch(reject);
      },
      fail: (err) => {
        reject(classifyFailure((err && err.errMsg) || ''));
      },
    });
  });
}

export function setPendingImage(image: PickedImage): void {
  pendingImage = image;
}

export function takePendingImage(): PickedImage | null {
  const image = pendingImage;
  pendingImage = null;
  return image;
}

export function clearPendingImage(): void {
  pendingImage = null;
}
