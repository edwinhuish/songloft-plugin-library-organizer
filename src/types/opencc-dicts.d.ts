/* opencc-js 的 exports "./*" 通配子路径（词典文件）只发布 ESM JS，无类型声明；
   词典内容为 "源词 目标词|…" 序列化字符串。 */
declare module 'opencc-js/dict/*' {
  const dict: string
  export default dict
}
