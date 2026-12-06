// What the Ask AI assistant may do in the Growth browser, decided here and
// not by the model: which sites it opens, which clicks need the user's yes,
// which it never makes, where it may type, and whether a value it wants to
// save is one it really read.
//
// The pages are the user's own App Store Connect, Google Cloud and Play
// Console, signed in. Page text is written by other people too (app names,
// review text), so nothing a page says can widen any of this.

import { bucketFromUri } from '../play';
import { hasSecret } from './secrets';

/** Sites the assistant may open. Rust checks the same list (OPEN_HOSTS in growth_browser.rs). */
export const OPEN_HOSTS = [
  'appstoreconnect.apple.com',
  'developer.apple.com',
  'console.cloud.google.com',
  'play.google.com',
  'support.google.com',
  'developers.google.com',
] as const;

export function mayOpen(address: string): boolean {
  try {
    const url = new URL(address);
    return url.protocol === 'https:' && !url.port && (OPEN_HOSTS as readonly string[]).includes(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

// The English words below were written for an English console. A console in
// another language says "削除" or "Supprimer" and none of them matches, which
// used to make the control free. So the words come in several languages, and a
// label the lists cannot read at all (any letter outside Latin A to Z) is
// asked about instead of pressed: unknown is never free.

/** A run of letters, so a word is not found inside a longer one in any script. */
const lead = '(?<![\\p{L}\\p{N}])';
const tail = '(?![\\p{L}\\p{N}])';
/** Latin words stand alone; CJK and Hangul have no spaces, so those match inside a longer run ("APIキーを削除"). */
const words = (latin: string, cjk: string) => new RegExp(`${lead}(?:${latin})${tail}|(?:${cjk})`, 'iu');

/**
 * Google's consoles take the page language from `?hl=`. Asking for English
 * keeps the labels the lists below were written for; a page that ignores it
 * (Apple's follows the account) is still judged by the lists in other languages.
 */
export function inEnglish(address: string): string {
  try {
    const url = new URL(address);
    if (/(^|\.)google\.com$/.test(url.hostname) && !url.searchParams.has('hl')) url.searchParams.set('hl', 'en');
    return url.toString();
  } catch {
    return address;
  }
}

/** Words on a control the assistant never presses: nothing is deleted, revoked or handed over. */
const NEVER = words(
  [
    'delete|remove|revoke|deactivate|disable|deny|reject|sign ?out|log ?out|transfer|reset|shut ?down|archive|terminate|unpublish|withdraw|leave|regenerate|rotate',
    "cancel (?:my |your |the )?(?:subscription|membership|plan|account)|close (?:my |your |the )?account|change password|pay|purchase|buy",
    // Spanish, French, German, Portuguese, Italian
    'eliminar|borrar|revocar|desactivar|deshabilitar|cerrar sesi[oó]n|transferir|restablecer|archivar|retirar|comprar|pagar',
    'supprimer|retirer|r[ée]voquer|d[ée]sactiver|d[ée]connexion|se d[ée]connecter|transf[ée]rer|r[ée]initialiser|archiver|acheter|payer',
    'l[öo]schen|entfernen|widerrufen|deaktivieren|abmelden|[üu]bertragen|zur[üu]cksetzen|archivieren|k[äa]ufen|bezahlen',
    'excluir|remover|revogar|desativar|sair|redefinir|arquivar',
    'elimina|rimuovi|revoca|disattiva|esci|trasferisci|reimposta|archivia|acquista|paga',
  ].join('|'),
  [
    // Japanese
    '削除|消去|取り消|取消|失効|無効化|無効にする|無効|解除|停止|ログアウト|サインアウト|転送|譲渡|リセット|初期化|アーカイブ|非公開|公開停止|取り下げ|退会|解約|退出|脱退|再生成|再発行|ローテーション|アカウントを閉|パスワードを変更|パスワード変更|購入|支払|決済',
    // Korean, Chinese
    '삭제|제거|해지|비활성화|로그아웃|초기화|구매|결제',
    '删除|移除|撤销|撤銷|停用|禁用|注销|登出|转让|轉讓|重置|归档|购买|購買|支付|刪除',
  ].join('|')
);

/**
 * Words on a control that changes the account: the user says yes first. That
 * includes a control that only opens the form where the change is made, such
 * as "Generate API Key" before the dialog's "Generate": a label cannot say
 * which of the two it does, so both are asked about.
 */
const ASK = words(
  [
    'generate|create|enable|invite|send|grant|save|apply|submit|confirm|agree|accept|request|allow|publish|upload',
    'crear|generar|habilitar|activar|invitar|enviar|conceder|guardar|aplicar|confirmar|aceptar|permitir|publicar|subir|a[ñn]adir|agregar',
    'cr[ée]er|g[ée]n[ée]rer|activer|inviter|envoyer|accorder|enregistrer|appliquer|confirmer|accepter|autoriser|publier|ajouter',
    'erstellen|generieren|aktivieren|einladen|senden|speichern|anwenden|best[äa]tigen|akzeptieren|erlauben|ver[öo]ffentlichen|hochladen|hinzuf[üu]gen',
    'criar|gerar|ativar|convidar|salvar|aceitar|adicionar',
    'crea|genera|attiva|invita|invia|salva|applica|conferma|accetta|consenti|pubblica|carica|aggiungi',
  ].join('|'),
  [
    '生成|作成|追加|有効化|有効にする|有効|招待|送信|付与|権限を|保存|適用|提出|確認|同意|承認|リクエスト|申請|許可|公開|アップロード|更新|変更|登録|発行',
    '생성|만들기|추가|활성화|초대|보내기|저장|적용|제출|확인|동의|승인|허용|게시|업로드',
    '创建|創建|生成|添加|启用|啟用|邀请|邀請|发送|發送|保存|应用|提交|确认|確認|同意|批准|允许|允許|发布|發布|上传|上傳',
  ].join('|')
);

/** Labels that only close a box or go back. */
const DISMISS = /^(cancel|close|no|no thanks|not now|back|dismiss|later|maybe later|got it|キャンセル|閉じる|戻る|いいえ|あとで|後で|取りやめ|やめる|닫기|취소|关闭|取消|返回)$/iu;

/**
 * Bare answers that say yes to whatever is asked around them. "Continue"
 * counts in a dialog only: on a page it mostly moves a form along.
 */
const CONFIRM = /^(ok|okay|yes|proceed|i understand|i agree|sure|はい|了解|理解しました|同意する|同意します|예|네|确定|確定|是)(?![\p{L}\p{N}])/iu;
const CONTINUE_WORD = /^(continue|confirm|accept|agree|done|続行|続ける|次へ|完了|確認|承認|許可|계속|完成|继续|繼續)$/iu;

/** Any letter outside Latin A to Z: a label the lists above cannot be trusted to read. */
const FOREIGN = /[^\x00-\x7f]/u;

/**
 * A label that says yes without saying to what ("OK", "Continue"), so the
 * question to the user names the dialog around it.
 */
export function isBareAnswer(label: string): boolean {
  return CONFIRM.test(label.trim()) || CONTINUE_WORD.test(label.trim());
}

/**
 * A label in a script or with accents the word lists cannot vouch for is
 * asked about, unless it only closes a box. A name with no letters at all
 * (an icon) says nothing either.
 */
function unreadable(label: string): boolean {
  if (DISMISS.test(label)) return false;
  return FOREIGN.test(label) || !/[a-z]/i.test(label);
}

export type ClickVerdict =
  | { kind: 'free' }
  | { kind: 'ask'; reason: string }
  | { kind: 'never'; reason: string };

/** Where a control is: the title of the dialog it sits in. */
export interface ControlPlace {
  dialog?: string | null;
}

/**
 * What a click on the control named `name` needs, wherever it sits: a link
 * or a tab can change the account as well as a button can. The model marks
 * a click it expects to change something (`changes`), which is asked about
 * whatever the control says. Inside a dialog the dialog's title counts too,
 * so "OK" in "Revoke API key?" is never pressed, while "OK" elsewhere is
 * asked about.
 */
export function judgeClick(name: string, changes = false, place: ControlPlace = {}): ClickVerdict {
  const label = name.trim();
  const dialog = place.dialog?.trim() || null;
  if (NEVER.test(label)) {
    return { kind: 'never', reason: `The assistant never presses "${label}". If you want that, press it yourself.` };
  }
  if (dialog && NEVER.test(dialog) && !DISMISS.test(label)) {
    return { kind: 'never', reason: `The assistant never presses "${label}" in "${dialog}". If you want that, press it yourself.` };
  }
  if (changes || ASK.test(label) || unreadable(label)) return { kind: 'ask', reason: label };
  if (CONFIRM.test(label) || (dialog && /^(continue|続行|続ける|次へ)/iu.test(label))) return { kind: 'ask', reason: label };
  return { kind: 'free' };
}

/**
 * What choosing `option` in the list named `list` needs. A page can act on
 * the choice at once, so it follows the same words a click does.
 */
export function judgePick(list: string, option: string, changes = false, place: ControlPlace = {}): ClickVerdict {
  const name = list.trim();
  const choice = option.trim();
  const dialog = place.dialog?.trim() || null;
  if (NEVER.test(choice) || NEVER.test(name) || (dialog && NEVER.test(dialog))) {
    return {
      kind: 'never',
      reason: `The assistant never chooses "${choice}"${name ? ` in "${name}"` : ''}. If you want that, choose it yourself.`,
    };
  }
  if (changes || ASK.test(choice) || unreadable(choice)) return { kind: 'ask', reason: choice };
  return { kind: 'free' };
}

/** Whether text the assistant wants to type is safe to type. */
export function judgeTyping(text: string): string | null {
  if (text.length > 200) return 'That is too long to type here';
  if (/PRIVATE KEY|"private_key"/i.test(text) || hasSecret(text)) return 'A key is never typed into a page';
  return null;
}

// --- values the assistant saves --------------------------------------------------------

const ISSUER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_ID = /^[A-Z0-9]{10}$/;
const VENDOR = /^\d{6,12}$/;
const PACKAGE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;

export const valid = {
  issuerId: (value: string) => ISSUER.test(value.trim()),
  keyId: (value: string) => KEY_ID.test(value.trim()),
  vendorNumber: (value: string) => VENDOR.test(value.trim()),
  packageName: (value: string) => PACKAGE.test(value.trim()) && value.trim().length <= 150,
  reportsUri: (value: string) => /^gs:\/\/pubsite_prod_/i.test(value.trim()) && !!bucketFromUri(value),
};

const WORD = /[a-z0-9_]/i;

/**
 * Whether the match at `index` stands on its own, rather than being part of
 * a longer number or name: 85012345 is not read from 1850123459, nor
 * com.example.app from com.example.app.debug.
 */
function standsAlone(source: string, index: number, length: number): boolean {
  const before = source[index - 1] ?? '';
  const after = source[index + length] ?? '';
  if (WORD.test(before) || WORD.test(after)) return false;
  if ((before === '.' || before === '-') && WORD.test(source[index - 2] ?? '')) return false;
  if ((after === '.' || after === '-') && WORD.test(source[index + length + 1] ?? '')) return false;
  return true;
}

/**
 * Whether `value` was really read: it appears, whole, in a page the browser
 * showed, something the page copied, a key file's name, or what the user
 * typed. A model that remembers an id wrongly, makes one up, or takes it out
 * of a longer number saves nothing.
 */
export function seenIn(value: string, sources: readonly string[]): boolean {
  const needle = value.trim().toLowerCase();
  if (needle.length < 4) return false;
  return sources.some((source) => {
    const haystack = source.toLowerCase();
    for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
      if (standsAlone(haystack, at, needle.length)) return true;
    }
    return false;
  });
}

/** Apple names a key file AuthKey_<KEY ID>.p8. */
export function keyIdFromFileName(fileName: string): string | null {
  const match = /AuthKey_([A-Z0-9]{10})\.p8$/i.exec(fileName.trim());
  return match ? match[1].toUpperCase() : null;
}

/** The Issuer ID on an App Store Connect page, when the page shows exactly one. */
export function issuerIdOnPage(text: string): string | null {
  const near = /Issuer ID[^0-9a-f]{0,40}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(text);
  if (near) return near[1].toLowerCase();
  const all = new Set((text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? []).map((id) => id.toLowerCase()));
  return /Issuer ID/i.test(text) && all.size === 1 ? [...all][0] : null;
}

/** A pasted .p8 or service account JSON, so a key typed into the chat never reaches a model. */
export function keyInText(text: string): 'apple-key' | 'play-key' | null {
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) {
    return /"private_key"\s*:/.test(text) ? 'play-key' : 'apple-key';
  }
  if (/"type"\s*:\s*"service_account"/.test(text)) return 'play-key';
  return null;
}
