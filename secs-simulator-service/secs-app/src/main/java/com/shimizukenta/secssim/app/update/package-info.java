/**
 * 远程更新检查：读取 GitHub Release 最新版本并与当前版本比较。
 *
 * <p>只做"检查 + 提示下载"，不下载也不安装；网络访问集中在这里，
 * 运行时只负责装配，HTTP 层只负责转发结果。</p>
 */
package com.shimizukenta.secssim.app.update;
