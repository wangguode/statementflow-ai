"use client";

import React from "react";
import Link from "next/link";

// 记住访客来自哪个银行指南，工作台据此预载样本；链接本身固定为 /#workbench，不再生成 ?bank= 参数网址。
export function WorkspaceBankLink({
  bankSlug,
  className,
  children,
}: {
  bankSlug: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href="/#workbench"
      className={className}
      onClick={() => {
        try {
          window.sessionStorage.setItem("sf_workspace_bank_v1", bankSlug);
        } catch {
          // 隐私模式下无法写入时，工作台按默认样本打开
        }
      }}
    >
      {children}
    </Link>
  );
}
