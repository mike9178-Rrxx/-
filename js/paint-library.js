/* GSI Creos, Mr.Hobby Catalogue 2024–2025 (January 2025):
 * https://www.mr-hobby.com/uploads/catalogs/01KFWR0BFQHA6TGDVX1ZQM4TBG.pdf
 * PDF p. 1: Mr.Color C-series; PDF p. 6 (printed 06): Aqueous Hobby Color H-series.
 * Codes and surface finishes follow the chart legends; names are translated into Chinese.
 * HEX is an approximate screen color: mode of the inner 11 × 11 pixels in each
 * color swatch, rendered at 120 dpi using Poppler RGB. Use actual paint as reference.
 * Tinted clear colors are grouped under 透明, with their catalogue sheen in gloss.
 * Clear coats without a colored swatch and other product lines are not included.
 */
const PaintLibrary = (() => {
  'use strict';
  // Each row: { code, line, name, finish, hex }.
  const rows = [
    { code: 'C1', line: 'Mr.Color', name: '白色', finish: '光泽', hex: '#FFFFFF' },
    { code: 'C2', line: 'Mr.Color', name: '黑色', finish: '光泽', hex: '#231F20' },
    { code: 'C3', line: 'Mr.Color', name: '红色', finish: '光泽', hex: '#ED1C24' },
    { code: 'C4', line: 'Mr.Color', name: '黄色', finish: '光泽', hex: '#FDDD04' },
    { code: 'C5', line: 'Mr.Color', name: '蓝色', finish: '光泽', hex: '#2056AE' },
    { code: 'C6', line: 'Mr.Color', name: '绿色', finish: '光泽', hex: '#0E612E' },
    { code: 'C7', line: 'Mr.Color', name: '棕色', finish: '光泽', hex: '#C93331' },
    { code: 'C8', line: 'Mr.Color', name: '银色', finish: '金属', hex: '#D3D2D2' },
    { code: 'C9', line: 'Mr.Color', name: '金色', finish: '金属', hex: '#D7AB1E' },
    { code: 'C10', line: 'Mr.Color', name: '铜色', finish: '金属', hex: '#CA642F' },
    { code: 'C11', line: 'Mr.Color', name: '浅鸥灰', finish: '半光泽', hex: '#B3BABC' },
    { code: 'C12', line: 'Mr.Color', name: '橄榄褐（1）', finish: '半光泽', hex: '#635934' },
    { code: 'C13', line: 'Mr.Color', name: '中性灰', finish: '半光泽', hex: '#65747A' },
    { code: 'C14', line: 'Mr.Color', name: '海军蓝', finish: '半光泽', hex: '#294C5C' },
    { code: 'C17', line: 'Mr.Color', name: 'RLM71 深绿', finish: '半光泽', hex: '#4B4C43' },
    { code: 'C18', line: 'Mr.Color', name: 'RLM70 黑绿', finish: '半光泽', hex: '#283647' },
    { code: 'C19', line: 'Mr.Color', name: '沙棕色', finish: '半光泽', hex: '#937B38' },
    { code: 'C22', line: 'Mr.Color', name: '深土棕', finish: '半光泽', hex: '#524B42' },
    { code: 'C28', line: 'Mr.Color', name: '钢色', finish: '金属', hex: '#231F20' },
    { code: 'C29', line: 'Mr.Color', name: '船底红', finish: '半光泽', hex: '#5A3039' },
    { code: 'C31', line: 'Mr.Color', name: '深灰（1）', finish: '半光泽', hex: '#808786' },
    { code: 'C33', line: 'Mr.Color', name: '消光黑', finish: '消光', hex: '#231F20' },
    { code: 'C34', line: 'Mr.Color', name: '天蓝色', finish: '光泽', hex: '#0994DC' },
    { code: 'C38', line: 'Mr.Color', name: '橄榄褐（2）', finish: '消光', hex: '#4B5E5D' },
    { code: 'C39', line: 'Mr.Color', name: '深黄（沙黄）', finish: '消光', hex: '#3F4C3A' },
    { code: 'C40', line: 'Mr.Color', name: '德军灰', finish: '消光', hex: '#B49154' },
    { code: 'C41', line: 'Mr.Color', name: '红棕色', finish: '消光', hex: '#30414A' },
    { code: 'C43', line: 'Mr.Color', name: '木棕色', finish: '半光泽', hex: '#664B34' },
    { code: 'C44', line: 'Mr.Color', name: '黄褐色', finish: '半光泽', hex: '#BF9D5C' },
    { code: 'C47', line: 'Mr.Color', name: '透明红', finish: '透明', hex: '#ED1C24', gloss: '光泽' },
    { code: 'C48', line: 'Mr.Color', name: '透明黄', finish: '透明', hex: '#FCD205', gloss: '光泽' },
    { code: 'C49', line: 'Mr.Color', name: '透明橙', finish: '透明', hex: '#F1511B', gloss: '光泽' },
    { code: 'C50', line: 'Mr.Color', name: '透明蓝', finish: '透明', hex: '#00ADEF', gloss: '光泽' },
    { code: 'C51', line: 'Mr.Color', name: '肤色', finish: '半光泽', hex: '#E1A36A' },
    { code: 'C52', line: 'Mr.Color', name: '原野灰（2）', finish: '消光', hex: '#3C5151' },
    { code: 'C54', line: 'Mr.Color', name: '卡其绿', finish: '消光', hex: '#374640' },
    { code: 'C57', line: 'Mr.Color', name: '金属蓝绿', finish: '金属', hex: '#147A75' },
    { code: 'C58', line: 'Mr.Color', name: '橙黄色', finish: '半光泽', hex: '#F36717' },
    { code: 'C59', line: 'Mr.Color', name: '橙色', finish: '光泽', hex: '#EF3120' },
    { code: 'C61', line: 'Mr.Color', name: '烧铁色', finish: '金属', hex: '#4F505A' },
    { code: 'C62', line: 'Mr.Color', name: '消光白', finish: '消光', hex: '#FFFFFF' },
    { code: 'C63', line: 'Mr.Color', name: '粉红色', finish: '光泽', hex: '#F24F98' },
    { code: 'C65', line: 'Mr.Color', name: '亮蓝色', finish: '光泽', hex: '#254AA5' },
    { code: 'C66', line: 'Mr.Color', name: '亮绿色', finish: '光泽', hex: '#00A650' },
    { code: 'C67', line: 'Mr.Color', name: '紫色', finish: '光泽', hex: '#422D88' },
    { code: 'C69', line: 'Mr.Color', name: '米白色', finish: '光泽', hex: '#F7F4EF' },
    { code: 'C70', line: 'Mr.Color', name: '深绿色', finish: '消光', hex: '#374640' },
    { code: 'C71', line: 'Mr.Color', name: '午夜蓝', finish: '光泽', hex: '#36454F' },
    { code: 'C75', line: 'Mr.Color', name: '金属红', finish: '金属', hex: '#AD252B' },
    { code: 'C76', line: 'Mr.Color', name: '金属蓝', finish: '金属', hex: '#2056AE' },
    { code: 'C77', line: 'Mr.Color', name: '金属绿', finish: '金属', hex: '#0B905A' },
    { code: 'C78', line: 'Mr.Color', name: '金属黑', finish: '金属', hex: '#231F20' },
    { code: 'C79', line: 'Mr.Color', name: '亮红色', finish: '光泽', hex: '#ED1C24' },
    { code: 'C80', line: 'Mr.Color', name: '钴蓝色', finish: '半光泽', hex: '#2E3192' },
    { code: 'C90', line: 'Mr.Color', name: '亮银色', finish: '金属', hex: '#C8C7C7' },
    { code: 'C92', line: 'Mr.Color', name: '半光黑', finish: '半光泽', hex: '#231F20' },
    { code: 'C97', line: 'Mr.Color', name: '浅灰色', finish: '光泽', hex: '#A7B7A9' },
    { code: 'C101', line: 'Mr.Color', name: '烟灰色', finish: '光泽', hex: '#352A21' },
    { code: 'C107', line: 'Mr.Color', name: '角色白', finish: '半光泽', hex: '#F2F3EE' },
    { code: 'C108', line: 'Mr.Color', name: '角色红', finish: '半光泽', hex: '#C82128' },
    { code: 'C109', line: 'Mr.Color', name: '角色黄', finish: '半光泽', hex: '#F47216' },
    { code: 'C110', line: 'Mr.Color', name: '角色蓝', finish: '半光泽', hex: '#254AA5' },
    { code: 'C138', line: 'Mr.Color', name: '透明绿', finish: '透明', hex: '#00A650', gloss: '光泽' },
    { code: 'C156', line: 'Mr.Color', name: '超级白 IV', finish: '光泽', hex: '#FFFFFF' },
    { code: 'H1', line: 'Aqueous Hobby Color', name: '白色', finish: '光泽', hex: '#FFFFFF' },
    { code: 'H2', line: 'Aqueous Hobby Color', name: '黑色', finish: '光泽', hex: '#231F20' },
    { code: 'H3', line: 'Aqueous Hobby Color', name: '红色', finish: '光泽', hex: '#ED1C24' },
    { code: 'H4', line: 'Aqueous Hobby Color', name: '黄色', finish: '光泽', hex: '#FDDD04' },
    { code: 'H5', line: 'Aqueous Hobby Color', name: '蓝色', finish: '光泽', hex: '#2056AE' },
    { code: 'H6', line: 'Aqueous Hobby Color', name: '绿色', finish: '光泽', hex: '#158F48' },
    { code: 'H7', line: 'Aqueous Hobby Color', name: '棕色', finish: '光泽', hex: '#C93331' },
    { code: 'H8', line: 'Aqueous Hobby Color', name: '银色', finish: '金属', hex: '#D3D2D2' },
    { code: 'H9', line: 'Aqueous Hobby Color', name: '金色', finish: '金属', hex: '#D7AB1E' },
    { code: 'H10', line: 'Aqueous Hobby Color', name: '铜色', finish: '金属', hex: '#CA642F' },
    { code: 'H11', line: 'Aqueous Hobby Color', name: '消光白', finish: '消光', hex: '#FFFFFF' },
    { code: 'H12', line: 'Aqueous Hobby Color', name: '消光黑', finish: '消光', hex: '#231F20' },
    { code: 'H13', line: 'Aqueous Hobby Color', name: '消光红', finish: '消光', hex: '#DB1F26' },
    { code: 'H14', line: 'Aqueous Hobby Color', name: '橙色', finish: '光泽', hex: '#EF3120' },
    { code: 'H15', line: 'Aqueous Hobby Color', name: '亮蓝色', finish: '光泽', hex: '#254AA5' },
    { code: 'H16', line: 'Aqueous Hobby Color', name: '黄绿色', finish: '光泽', hex: '#37A83F' },
    { code: 'H17', line: 'Aqueous Hobby Color', name: '可可棕', finish: '光泽', hex: '#5B3135' },
    { code: 'H18', line: 'Aqueous Hobby Color', name: '钢色', finish: '金属', hex: '#231F20' },
    { code: 'H19', line: 'Aqueous Hobby Color', name: '粉红色', finish: '光泽', hex: '#F24F98' },
    { code: 'H21', line: 'Aqueous Hobby Color', name: '米白色', finish: '光泽', hex: '#F7F4EF' },
    { code: 'H22', line: 'Aqueous Hobby Color', name: '灰色', finish: '光泽', hex: '#536577' },
    { code: 'H23', line: 'Aqueous Hobby Color', name: '亮红色', finish: '光泽', hex: '#ED1C24' },
    { code: 'H24', line: 'Aqueous Hobby Color', name: '橙黄色', finish: '光泽', hex: '#F36717' },
    { code: 'H25', line: 'Aqueous Hobby Color', name: '天蓝色', finish: '光泽', hex: '#0994DC' },
    { code: 'H26', line: 'Aqueous Hobby Color', name: '亮绿色', finish: '光泽', hex: '#00A650' },
    { code: 'H27', line: 'Aqueous Hobby Color', name: '黄褐色', finish: '光泽', hex: '#BF9D5C' },
    { code: 'H28', line: 'Aqueous Hobby Color', name: '金属黑', finish: '金属', hex: '#231F20' },
    { code: 'H32', line: 'Aqueous Hobby Color', name: '原野灰（1）', finish: '光泽', hex: '#30414A' },
    { code: 'H35', line: 'Aqueous Hobby Color', name: '钴蓝色', finish: '光泽', hex: '#2E3192' },
    { code: 'H36', line: 'Aqueous Hobby Color', name: '深绿色', finish: '光泽', hex: '#3F4C3A' },
    { code: 'H37', line: 'Aqueous Hobby Color', name: '木棕色', finish: '光泽', hex: '#664B34' },
    { code: 'H39', line: 'Aqueous Hobby Color', name: '紫色', finish: '光泽', hex: '#422D88' },
    { code: 'H42', line: 'Aqueous Hobby Color', name: '蓝灰色', finish: '光泽', hex: '#3E688B' },
    { code: 'H44', line: 'Aqueous Hobby Color', name: '肤色', finish: '光泽', hex: '#E1A36A' },
    { code: 'H46', line: 'Aqueous Hobby Color', name: '翡翠绿', finish: '光泽', hex: '#1AAE59' },
    { code: 'H47', line: 'Aqueous Hobby Color', name: '红棕色', finish: '光泽', hex: '#6D2E33' },
    { code: 'H48', line: 'Aqueous Hobby Color', name: '原野灰（2）', finish: '光泽', hex: '#3C5151' },
    { code: 'H51', line: 'Aqueous Hobby Color', name: '浅鸥灰', finish: '半光泽', hex: '#B3BABC' },
    { code: 'H52', line: 'Aqueous Hobby Color', name: '橄榄褐（1）', finish: '半光泽', hex: '#584E25' },
    { code: 'H53', line: 'Aqueous Hobby Color', name: '中性灰', finish: '半光泽', hex: '#536577' },
    { code: 'H54', line: 'Aqueous Hobby Color', name: '海军蓝', finish: '半光泽', hex: '#294C5C' },
    { code: 'H58', line: 'Aqueous Hobby Color', name: '内舱绿', finish: '半光泽', hex: '#A8A221' },
    { code: 'H63', line: 'Aqueous Hobby Color', name: '金属蓝绿', finish: '金属', hex: '#1F6365' },
    { code: 'H76', line: 'Aqueous Hobby Color', name: '烧铁色', finish: '金属', hex: '#7A6D73' },
    { code: 'H77', line: 'Aqueous Hobby Color', name: '轮胎黑', finish: '消光', hex: '#231F20' },
    { code: 'H78', line: 'Aqueous Hobby Color', name: '橄榄褐（2）', finish: '半光泽', hex: '#3F4C3A' },
    { code: 'H79', line: 'Aqueous Hobby Color', name: '沙黄（深黄）', finish: '半光泽', hex: '#B49154' },
    { code: 'H87', line: 'Aqueous Hobby Color', name: '金属红', finish: '金属', hex: '#A23252' },
    { code: 'H88', line: 'Aqueous Hobby Color', name: '金属蓝', finish: '金属', hex: '#2156A3' },
    { code: 'H89', line: 'Aqueous Hobby Color', name: '金属绿', finish: '金属', hex: '#0A9168' },
    { code: 'H90', line: 'Aqueous Hobby Color', name: '透明红', finish: '透明', hex: '#ED1C24', gloss: '光泽' },
    { code: 'H91', line: 'Aqueous Hobby Color', name: '透明黄', finish: '透明', hex: '#FCD205', gloss: '光泽' },
    { code: 'H92', line: 'Aqueous Hobby Color', name: '透明橙', finish: '透明', hex: '#F1511B', gloss: '光泽' },
    { code: 'H93', line: 'Aqueous Hobby Color', name: '透明蓝', finish: '透明', hex: '#00ADEF', gloss: '光泽' },
    { code: 'H94', line: 'Aqueous Hobby Color', name: '透明绿', finish: '透明', hex: '#00A650', gloss: '光泽' },
  ];
  const entries = Object.freeze(rows.map(Object.freeze));
  const byCode = new Map(entries.map(paint => [paint.code, paint]));

  function get(code) {
    return typeof code === 'string' ? byCode.get(code.trim().toUpperCase()) || null : null;
  }

  function forColor(code, hex) {
    const paint = get(code);
    return paint && typeof hex === 'string' &&
      paint.hex.toUpperCase() === ('#' + hex.replace(/^#/, '')).toUpperCase() ? paint : null;
  }

  const label = paint => '郡士 ' + paint.line + ' ' + paint.code + ' ' + paint.name;
  return { entries, get, forColor, label };
})();
