"use client";

// ===========================================
// UPLOAD-01: ช่องแนบไฟล์ชุดเดียวทั้งระบบ — ลากไฟล์มาวาง หรือ คลิกเลือกไฟล์ (Pim 22/12/2569)
//   รับเฉพาะ PDF / JPG / PNG ตามเนื้อไฟล์จริง (checkUploadFile) — server ตรวจซ้ำเสมอ
//   useFileDrop: ใช้กับกล่องที่มีหน้าตาเฉพาะของตัวเอง (ช่องอ่านใบเสร็จ / บัตรประชาชน / statement)
// ===========================================

import { useEffect, useId, useRef, useState } from "react";
import {
  checkUploadFile,
  IMAGE_UPLOAD_ACCEPT,
  MAX_UPLOAD_BYTES,
  UPLOAD_ACCEPT,
  UPLOAD_TYPES_LABEL,
} from "@/lib/security/upload-types";

const hasFiles = (e: DragEvent | React.DragEvent) => Array.from(e.dataTransfer?.types || []).includes("Files");

/** ปล่อยไฟล์พลาดนอกช่องแนบ → เบราว์เซอร์ไม่เปิดไฟล์ทับหน้า (ข้อมูลที่กรอกไม่หาย) — ใช้ในหน้าที่มีช่องลากวาง */
export function useWindowFileDropGuard() {
  useEffect(() => {
    const guard = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, []);
}

/**
 * ลากวาง + ตรวจไฟล์ · onFiles ได้เฉพาะไฟล์ที่ผ่าน · onError = ข้อความของไฟล์แรกที่ไม่ผ่าน
 * ระหว่างที่ช่องนี้แสดงอยู่ ปล่อยไฟล์พลาดนอกช่อง → เบราว์เซอร์ไม่เปิดไฟล์ทับหน้า (ข้อมูลที่กรอกไม่หาย)
 */
export function useFileDrop({
  onFiles,
  onError,
  disabled,
  multiple,
  imagesOnly,
}: {
  onFiles: (files: File[]) => void;
  onError?: (message: string | null) => void;
  disabled?: boolean;
  multiple?: boolean;
  imagesOnly?: boolean;
}) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  useWindowFileDropGuard();

  /** ตรวจแล้วส่งต่อ — ใช้ได้ทั้งจากการลากวางและจาก <input type="file"> */
  const accept = async (list: FileList | File[] | null | undefined) => {
    const files = Array.from(list || []);
    if (files.length === 0 || disabled) return;
    const picked = multiple ? files : files.slice(0, 1);
    const ok: File[] = [];
    let firstError: string | null = null;
    for (const f of picked) {
      const err = await checkUploadFile(f, { imagesOnly });
      if (err) firstError ??= picked.length > 1 ? `${f.name}: ${err}` : err;
      else ok.push(f);
    }
    if (ok.length) onFiles(ok);
    onError?.(firstError); // หลัง onFiles — ผู้เรียกที่ล้าง error ตอนเริ่มอัปโหลดจะไม่ลบข้อความไฟล์ที่ถูกปฏิเสธ
  };

  const dropProps = {
    onDragEnter: (e: React.DragEvent) => {
      if (disabled || !hasFiles(e)) return;
      e.preventDefault();
      depth.current += 1;
      setDragging(true);
    },
    onDragOver: (e: React.DragEvent) => {
      if (disabled || !hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: () => {
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDragging(false);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      depth.current = 0;
      setDragging(false);
      if (!disabled) void accept(e.dataTransfer.files);
    },
  };

  return { dragging, dropProps, accept };
}

/** กล่องแนบไฟล์มาตรฐาน: ลากมาวาง หรือ คลิกเลือก · แสดงชื่อไฟล์ที่เลือก + เปลี่ยน/เอาออก */
export function FileDropZone({
  file,
  onChange,
  label = "ลากไฟล์มาวาง หรือคลิกเพื่อเลือกไฟล์",
  disabled,
  imagesOnly,
  compact,
  ariaLabel,
}: {
  file: File | null;
  onChange: (file: File | null) => void;
  label?: string;
  disabled?: boolean;
  imagesOnly?: boolean;
  compact?: boolean;
  ariaLabel?: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const { dragging, dropProps, accept } = useFileDrop({
    onFiles: (fs) => onChange(fs[0]),
    onError: setError,
    disabled,
    imagesOnly,
  });
  const types = imagesOnly ? "JPG หรือ PNG" : UPLOAD_TYPES_LABEL;

  return (
    <div>
      <label
        htmlFor={inputId}
        className={`file-drop${compact ? " file-drop-compact" : ""}${dragging ? " is-dragging" : ""}${file ? " has-file" : ""}${disabled ? " is-disabled" : ""}`}
        {...dropProps}
      >
        <input
          ref={inputRef}
          id={inputId}
          type="file"
          className="file-drop-input"
          accept={imagesOnly ? IMAGE_UPLOAD_ACCEPT : UPLOAD_ACCEPT}
          disabled={disabled}
          aria-label={ariaLabel || label}
          aria-invalid={error ? true : undefined}
          onChange={(e) => {
            void accept(e.target.files);
            e.target.value = ""; // เลือกไฟล์เดิมซ้ำได้
          }}
        />
        {file ? (
          <span className="file-drop-file">
            <span aria-hidden>📎</span>
            <span className="file-drop-name">{file.name}</span>
            <span className="file-drop-size">({Math.max(1, Math.round(file.size / 1024))} KB)</span>
            <span className="file-drop-change">เปลี่ยนไฟล์</span>
          </span>
        ) : (
          <span className="file-drop-empty">
            <span className="file-drop-title">{dragging ? "ปล่อยไฟล์ที่นี่" : label}</span>
            <span className="file-drop-hint">
              {types} เท่านั้น · ไม่เกิน {MAX_UPLOAD_BYTES / 1024 / 1024} MB
            </span>
          </span>
        )}
      </label>
      {file && !disabled && (
        <button
          type="button"
          className="app-btn app-btn-ghost app-btn-sm file-drop-remove"
          onClick={() => {
            onChange(null);
            setError(null);
          }}
        >
          นำไฟล์ออก
        </button>
      )}
      {error && (
        <p className="file-drop-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * กล่องหน้าตาเฉพาะ (เช่น "แนบสำเนาบัตรประชาชน") ที่ต้องลากวาง/คลิกได้ — ห่อเนื้อหาเดิมด้วย <label>
 * onFile ได้เฉพาะไฟล์ที่ผ่านการตรวจ · onError = เหตุผลที่ไม่รับ
 */
export function FileDropTarget({
  onFile,
  onError,
  disabled,
  imagesOnly,
  style,
  draggingStyle,
  ariaLabel,
  children,
}: {
  onFile: (file: File) => void;
  onError: (message: string | null) => void;
  disabled?: boolean;
  imagesOnly?: boolean;
  style?: React.CSSProperties;
  draggingStyle?: React.CSSProperties;
  ariaLabel?: string;
  children: React.ReactNode;
}) {
  const { dragging, dropProps, accept } = useFileDrop({
    onFiles: (fs) => onFile(fs[0]),
    onError,
    disabled,
    imagesOnly,
  });
  return (
    <label
      {...dropProps}
      style={{
        ...style,
        ...(dragging ? { borderColor: "#16a34a", background: "#f0fdf4", ...draggingStyle } : null),
      }}
      className="file-drop-target"
    >
      {children}
      <input
        type="file"
        className="file-drop-input"
        accept={imagesOnly ? IMAGE_UPLOAD_ACCEPT : UPLOAD_ACCEPT}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(e) => {
          void accept(e.target.files);
          e.target.value = "";
        }}
      />
    </label>
  );
}
