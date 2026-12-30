/**
 * hangul.js — 두벌식 한글 조합기(화상 키보드용). 자모를 하나씩 받아 '조합 중인 한 글자'를 만든다.
 *
 *   push('ㅎ') → ''   text()='ㅎ'
 *   push('ㅏ') → ''   text()='하'
 *   push('ㄴ') → ''   text()='한'
 *   push('ㅏ') → '하' text()='나'   ← 받침이 다음 글자의 첫소리로 넘어감(한+ㅏ → 하나)
 *
 * push() 가 돌려주는 글자는 '확정된 글자'(조합 중 글자 앞에 붙일 것), text() 는 지금 조합 중인 글자.
 * back() 은 자모 하나씩 지운다(한 → 하 → ㅎ → 없음). 지울 게 없으면 false → 입력칸의 앞 글자를 지우면 된다.
 * 자모는 모두 호환 자모(ㄱ U+3131 …)로 주고받는다.
 */
const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';                  // 첫소리 19
const JUNG = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ';             // 가운뎃소리 21
const JONG = ' ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ';   // 받침 27 (+0번=받침 없음 자리)
const V_PAIR = { 'ㅗㅏ': 'ㅘ', 'ㅗㅐ': 'ㅙ', 'ㅗㅣ': 'ㅚ', 'ㅜㅓ': 'ㅝ', 'ㅜㅔ': 'ㅞ', 'ㅜㅣ': 'ㅟ', 'ㅡㅣ': 'ㅢ' };
const C_PAIR = {
  'ㄱㅅ': 'ㄳ', 'ㄴㅈ': 'ㄵ', 'ㄴㅎ': 'ㄶ', 'ㄹㄱ': 'ㄺ', 'ㄹㅁ': 'ㄻ', 'ㄹㅂ': 'ㄼ',
  'ㄹㅅ': 'ㄽ', 'ㄹㅌ': 'ㄾ', 'ㄹㅍ': 'ㄿ', 'ㄹㅎ': 'ㅀ', 'ㅂㅅ': 'ㅄ',
};

const isVowel = (c) => JUNG.includes(c);
/** 한글 자모 한 글자인가(키보드의 한글 키) */
export const isJamo = (c) => typeof c === 'string' && c.length === 1 && (CHO.includes(c) || isVowel(c));

export class HangulComposer {
  constructor() { this.reset(); }

  reset() { this.cho = ''; this.jung = []; this.jong = []; }

  get empty() { return !this.cho && !this.jung.length; }

  /** 되돌리기용 상태 사본(입력칸 글자 수 제한에 걸리면 되돌린다) */
  save() { return [this.cho, [...this.jung], [...this.jong]]; }
  load(s) { [this.cho, this.jung, this.jong] = [s[0], [...s[1]], [...s[2]]]; }

  /** 지금 조합 중인 글자('' / 자음 하나 / 모음 하나 / 완성 음절) */
  text() {
    const v = this.jung.length === 2 ? V_PAIR[this.jung.join('')] : (this.jung[0] || '');
    const f = this.jong.length === 2 ? C_PAIR[this.jong.join('')] : (this.jong[0] || '');
    if (this.cho && v) {
      const code = 0xAC00 + (CHO.indexOf(this.cho) * 21 + JUNG.indexOf(v)) * 28 + (f ? JONG.indexOf(f) : 0);
      return String.fromCharCode(code);
    }
    return this.cho || v;               // 받침은 모음 없이 생기지 않는다
  }

  /** 자모 하나 입력. 반환값 = 이번에 확정된 글자(없으면 ''). */
  push(c) {
    let out = '';
    const commit = () => { out += this.text(); this.reset(); };
    if (isVowel(c)) {
      if (this.jong.length) {                                   // 받침 → 다음 글자 첫소리(닭+ㅏ → 달가)
        const moved = this.jong.pop();
        commit();
        this.cho = moved; this.jung = [c];
      } else if (this.jung.length === 1 && V_PAIR[this.jung[0] + c]) {
        this.jung.push(c);                                      // ㅗ+ㅏ → ㅘ
      } else if (this.cho && !this.jung.length) {
        this.jung = [c];                                        // ㄱ+ㅏ → 가
      } else {
        commit(); this.jung = [c];                              // 모음만 따로
      }
    } else if (this.cho && this.jung.length) {
      if (!this.jong.length && JONG.indexOf(c) > 0) this.jong = [c];              // 가+ㄴ → 간 (ㄸㅃㅉ은 받침 불가)
      else if (this.jong.length === 1 && C_PAIR[this.jong[0] + c]) this.jong.push(c); // 갈+ㄱ → 갉
      else { commit(); this.cho = c; }
    } else {
      commit(); this.cho = c;                                   // 자음만 있거나 모음만 있으면 새 글자
    }
    return out;
  }

  /** 자모 하나 지우기. 지울 게 없으면 false. */
  back() {
    if (this.jong.length) this.jong.pop();
    else if (this.jung.length) this.jung.pop();
    else if (this.cho) this.cho = '';
    else return false;
    return true;
  }
}
