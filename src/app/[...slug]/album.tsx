"use client"

import { useEffect, useRef, useState } from "react";
import { deletePhoto, importKey, loadFileList, loadImage, putFileList, putImage } from "../../lib/firebase";
import { DecryptedImage } from "@/lib/decrypted-image";
import styles from './page.module.css'
import { JobQueue } from "@/lib/job-queue";
import { concat } from "@/lib/common";
import { filetypeinfo } from "magic-bytes.js";
import JSZip from "jszip";
import FileSaver from "file-saver"

export default function Album({ params }: { params: { slug: string[] } }) {
  const album_id = params.slug[0];
  const photo_id = params.slug[1];

  const updateQueue = useRef(new JobQueue('album'));

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [fileList, setFileList] = useState<string[]>([]);
  const [imageList, setImageList] = useState<DecryptedImage[]>([]);
  const [currentImage, setCurrentImage] = useState<DecryptedImage | null>();
  const [showEdit, setShowEdit] = useState(false);
  const [showPhotoDateTime, setShowPhotoDateTime] = useState(false);
  const [showPhotoDetail, setShowPhotoDetail] = useState(false);

  // カーソルキーによるナビゲーション
  useEffect(() => {
    function handler(event: KeyboardEvent) {
      if (!currentImage) return;
      const index = fileList.indexOf(currentImage.name);
      if (event.key === 'ArrowRight') {
        const nextImage = imageList[Math.min(fileList.length - 1, index + 1)];
        gotoPhoto(nextImage);
      }
      if (event.key === 'ArrowLeft') {
        const nextImage = imageList[Math.max(0, index - 1)];
        gotoPhoto(nextImage);
      }
    }
    function dragover(event: DragEvent) {
      event.preventDefault();
      // ドロップ可能にする
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    }
    function drop(event: DragEvent) {
      event.preventDefault();

      const files = event.dataTransfer?.files;
      if (!files || !files.length) return; // ファイルがない場合は何もしない

      // ファイルがある場合は、ファイルを追加する
      append(Array.from(files));
    }
    window.addEventListener('keydown', handler);
    window.addEventListener('dragover', dragover);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('keydown', handler);
      window.removeEventListener('dragover', dragover);
      window.removeEventListener('drop', drop);
    }
  }, [currentImage, fileList, imageList]);

  // アルバムの読込
  useEffect(() => {
    const hash = window.location.hash.substring(3);
    let active = true;
    updateQueue.current.enqueue(async () => {
      if (!active) return;
      setLoading(true);
      setLoadError('');
      try {
        const key = await importKey(hash);
        const names = Array.from(new Set(await loadFileList(album_id, key)));
        if (!active) return;
        setFileList(names);
        setImageList([]);
        await Promise.all(names.map(async name => {
          try {
            const image = await loadImage(album_id, name, key);
            if (active) setImageList(prev => [...prev, image].sort(
              (a, b) => names.indexOf(a.name) - names.indexOf(b.name)
            ));
          } catch {
            if (active) setLoadError(`${name} を読み込めませんでした。`);
          }
        }));
      } catch {
        if (active) setLoadError('画像一覧を読み込めませんでした。');
      } finally {
        if (active) setLoading(false);
      }
    });
    return () => { active = false; };
  }, [album_id]);

  // 単一フォトの読込
  useEffect(() => {
    setCurrentImage(imageList.filter(i => i.name === photo_id)[0]);
  }, [imageList, photo_id]);

  // shallowナビゲーションを実装
  // NOTE: 一枚画像の表示・非表示・カーソル移動でURLを変更するが、
  //       コンポーネントの再読み込みは行わない。
  function gotoPhoto(image: DecryptedImage | null) {
    if (!image) {
      window.history.pushState({}, "", `/${album_id}${window.location.hash}`);
      setCurrentImage(null);
        return;
    }
    window.history.pushState({}, "", `/${album_id}/${image.name}${window.location.hash}`);
    setCurrentImage(image);
  }

  // ファイル選択された場合の処理
  function onChangeFile(event: React.ChangeEvent<HTMLInputElement>) {
    const files = event.target.files;
    if (!files) return;

    append(Array.from(files));
  }

  function append(files: File[]) {
    const hash = window.location.hash.substring(3);
    for (const file of files) {
      updateQueue.current.enqueue(async () => {
        try {
          const key = await importKey(hash);
          const names = new Set(await loadFileList(album_id, key));
          if (names.has(file.name)) {
            alert(`${file.name}はすでに追加されています`);
            return;
          }

          const buffer = await file.arrayBuffer();
          const mime = filetypeinfo(Buffer.from(buffer))[0]?.mime;
          if (!mime) throw new Error(`fileType unknown: ${file.name}`);
          const iv = window.crypto.getRandomValues(new Uint8Array(12));
          const encrypted = await window.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, buffer);
          const image = new DecryptedImage(file.name, buffer);
          await putImage(album_id, file.name, concat(iv.buffer, encrypted), mime);
          const newFileList = Array.from(names.add(file.name));
          await putFileList(album_id, newFileList, key);
          setFileList(newFileList);
          setImageList(prev => [...prev, image]);
        } catch {
          alert(`${file.name} をアルバムに追加できませんでした。`);
        }
      });
    }
  }

  function deleteImage(image: DecryptedImage) {
    if (!confirm(`${image.name}を削除しますか？`)) return;

    const hash = window.location.hash.substring(3);
    updateQueue.current.enqueue(async () => {
      try {
        const key = await importKey(hash);
        const names = new Set(await loadFileList(album_id, key));
        const listed = names.delete(image.name);
        const newFileList = Array.from(names);
        if (listed) await putFileList(album_id, newFileList, key);
        setFileList(newFileList);
        setImageList(prev => prev.filter(i => i.name !== image.name));
        if (!listed) return;
      } catch {
        alert(`${image.name} を画像一覧から削除できませんでした。`);
        return;
      }

      try {
        await deletePhoto(album_id, image.name);
      } catch {
        alert(`${image.name} を一覧から削除しましたが、画像本体を削除できませんでした。`);
      }
    });
  }

  // すべての画像をzipしてダウンロード
  async function downloadAsZip() {
    const zip = new JSZip();
    imageList.forEach(image => {
      zip.file(image.name, image.decryptedData, {binary: true});
    });
    const zipFile = await zip.generateAsync({type:"blob"})
    FileSaver.saveAs(zipFile, `Photos-${album_id}.zip`);
  }

  return (
    <div>
      {currentImage && (
        <div className={styles.photo}>
          <img src={currentImage.url} onClick={() => gotoPhoto(null)} />
        </div>
      )}
      <label>
        <input type="checkbox" checked={showEdit} onChange={() => setShowEdit(prev => !prev)} />
        編集
      </label>
      <label>
        <input type="checkbox" checked={showPhotoDateTime} onChange={() => setShowPhotoDateTime(prev => !prev)} />
        撮影日時
      </label>
      <label>
        <input type="checkbox" checked={showPhotoDetail} onChange={() => setShowPhotoDetail(prev => !prev)} />
        写真詳細
      </label>
      {loadError && <p role="alert">{loadError}</p>}
      <ul>
        <li>読み込み処理中: {loading ? "Loading" : ""}</li>
        <li>全画像数: {fileList.length}</li>
        <li>読み込み完了画像数: {imageList.length}</li>
      </ul>

      {(showEdit || !fileList.length) && (
        <div>
          <p>
            画像を選択
            <input type="file" multiple onChange={onChangeFile} />
          </p>
          <p>
            画像のファイル名は公開情報になるので、秘匿すべき情報はファイル名に含まないこと。
          </p>
        </div>
      )}

      {fileList.length && (
        <div>
          <button onClick={downloadAsZip}>すべての画像をzipでダウンロード</button>
        </div>
      )}

      <div className={styles["photo-list"]}>
        {imageList.map(image => (
          <div key={image.url}>
            <img src={image.url} onClick={() => gotoPhoto(image)} />
            {/* // <img src="image?.url" *ngIf="image?.url" (click)="gotoPhoto(image)" /> */}
            <div>
              <a href={image.originalImageUrl} download={image.name}>{image.name}</a>
              {showEdit && (
                <button onClick={() => deleteImage(image)}>削除</button>
              )}
            </div>
            {showPhotoDateTime && (image.tags['DateTimeOriginal'] || image.tags['DateTime']) && (
              <div>
                撮影日時: {image.tags['DateTimeOriginal'] || image.tags['DateTime']}
              </div>
            )}
            {showPhotoDetail && (
            <div>
              Model: {image.tags['Model'] ?? '-'},
              SS: {image.exposureTime ?? '-'},
              F: {image.tags['FNumber']?.toString() ?? '-'},
              ISO: {image.tags['ISOSpeedRatings']?.toString() ?? '-'},
              {image.tags['FocalLength'] && (
                <span>
                焦点距離: {image.tags['FocalLength'].toString()}mm
                </span>
              )}
              {image.tags['FocalLengthIn35mmFilm'] && (
                <span>
                焦点距離（35mm換算）: {image.tags['FocalLengthIn35mmFilm'].toString()}mm
                </span>
              )}
              <label>
                <input type="checkbox" checked={image.showFullExif} onChange={() => {image.showFullExif = !image.showFullExif; setImageList([...imageList])}} />
                EXIF
              </label>
              {image.showFullExif && (
                <div>
                  {JSON.stringify(image.exifr)}
                </div>
              )}
            </div>
          )}
          </div>
        ))}
      </div>
    </div>
  );
}
