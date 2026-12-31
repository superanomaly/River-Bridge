const REGEX_KEYWORDS = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void',
  'throw', 'case', 'do', 'else', 'yield', 'await',
]);

function countNewlines(text) {
  let count = 0;
  for (const char of text) if (char === '\n') count += 1;
  return count;
}

export function analyzeSource(src) {
  const length = src.length;
  let i = 0;
  let out = '';
  let prev = 'op';
  let prevWord = '';
  let line = 1;
  const comments = [];

  const emit = (text) => {
    out += text;
    line += countNewlines(text);
  };
  const emitChar = (char) => {
    out += char;
    if (char === '\n') line += 1;
  };
  const trimTrailingSpacesOnCurrentLine = () => {
    let k = out.length;
    while (k > 0 && (out[k - 1] === ' ' || out[k - 1] === '\t')) k -= 1;
    out = out.slice(0, k);
  };
  const currentLineIsBlank = () => {
    const newline = out.lastIndexOf('\n');
    return /^[ \t]*$/.test(out.slice(newline + 1));
  };
  const regexAllowed = () => prev === 'op' || REGEX_KEYWORDS.has(prevWord);

  const consumeString = (quote) => {
    emit(quote);
    i += 1;
    while (i < length) {
      const char = src[i];
      emitChar(char);
      i += 1;
      if (char === '\\') {
        if (i < length) {
          emitChar(src[i]);
          i += 1;
        }
        continue;
      }
      if (char === quote) break;
    }
    prev = 'value';
    prevWord = '';
  };

  const consumeRegex = () => {
    emit('/');
    i += 1;
    let inClass = false;
    while (i < length) {
      const char = src[i];
      if (char === '\\') {
        emit(char);
        i += 1;
        if (i < length) {
          emitChar(src[i]);
          i += 1;
        }
        continue;
      }
      if (char === '\n') break;
      if (inClass) {
        if (char === ']') inClass = false;
      } else if (char === '[') {
        inClass = true;
      } else if (char === '/') {
        emit(char);
        i += 1;
        break;
      }
      emitChar(char);
      i += 1;
    }
    prev = 'value';
    prevWord = '';
  };

  const handleLineComment = () => {
    const start = i;
    const startLine = line;
    const startColumn = start - src.lastIndexOf('\n', start - 1);
    while (i < length && src[i] !== '\n') i += 1;
    comments.push({ kind: 'line', start, end: i, line: startLine, column: startColumn });
    trimTrailingSpacesOnCurrentLine();
    if (i < length && src[i] === '\n') {
      if (currentLineIsBlank()) {
        i += 1;
        if (out.endsWith('\r')) out = out.slice(0, -1);
        while (out === '' && src[i] === '\n') i += 1;
        while (out.endsWith('\n\n') && src[i] === '\n') i += 1;
      }
    }
  };

  const handleBlockComment = () => {
    const start = i;
    const startLine = line;
    const startColumn = start - src.lastIndexOf('\n', start - 1);
    i += 2;
    let hadNewline = false;
    while (i < length && !(src[i] === '*' && src[i + 1] === '/')) {
      if (src[i] === '\n') hadNewline = true;
      i += 1;
    }
    i = Math.min(length, i + 2);
    comments.push({ kind: 'block', start, end: i, line: startLine, column: startColumn });
    const blankBefore = currentLineIsBlank();
    trimTrailingSpacesOnCurrentLine();
    const restToEol = /^[ \t]*(\r?\n|$)/.exec(src.slice(i));
    if (blankBefore && restToEol) {
      i += restToEol[0].length;
      while (out === '' && src[i] === '\n') i += 1;
      while (out.endsWith('\n\n') && src[i] === '\n') i += 1;
      return;
    }
    if (restToEol) return;
    if (!hadNewline) emit(' ');
  };

  const scanCode = (insideTemplate) => {
    let depth = 0;
    while (i < length) {
      const char = src[i];
      if (insideTemplate) {
        if (char === '{') {
          depth += 1;
          emit(char);
          i += 1;
          prev = 'op';
          continue;
        }
        if (char === '}') {
          if (depth === 0) {
            emit('}');
            i += 1;
            return;
          }
          depth -= 1;
          emitChar(char);
          i += 1;
          prev = 'value';
          continue;
        }
      }
      if (char === '/' && src[i + 1] === '/') {
        i += 2;
        handleLineComment();
        continue;
      }
      if (char === '/' && src[i + 1] === '*') {
        handleBlockComment();
        continue;
      }
      if (char === '"' || char === "'") {
        consumeString(char);
        continue;
      }
      if (char === '`') {
        emit('`');
        i += 1;
        while (i < length && src[i] !== '`') {
          if (src[i] === '\\') {
            emit(src[i]);
            i += 1;
            if (i < length) {
              emitChar(src[i]);
              i += 1;
            }
            continue;
          }
          if (src[i] === '$' && src[i + 1] === '{') {
            emit('${');
            i += 2;
            prev = 'op';
            scanCode(true);
            continue;
          }
          emitChar(src[i]);
          i += 1;
        }
        if (i < length) {
          emit('`');
          i += 1;
        }
        prev = 'value';
        prevWord = '';
        continue;
      }
      if (char === '/') {
        if (regexAllowed()) {
          consumeRegex();
          continue;
        }
        emit(char);
        i += 1;
        prev = 'op';
        prevWord = '';
        continue;
      }
      if (/[A-Za-z_$]/.test(char)) {
        let word = '';
        while (i < length && /[A-Za-z0-9_$]/.test(src[i])) {
          word += src[i];
          i += 1;
        }
        emit(word);
        prevWord = word;
        prev = REGEX_KEYWORDS.has(word) ? 'op' : 'value';
        continue;
      }
      if (/[0-9]/.test(char)) {
        let number = '';
        while (i < length && /[0-9a-fA-FxXoObBn._]/.test(src[i])) {
          number += src[i];
          i += 1;
        }
        emit(number);
        prev = 'value';
        prevWord = '';
        continue;
      }
      if (char === ' ' || char === '\t' || char === '\r' || char === '\n') {
        emitChar(char);
        i += 1;
        continue;
      }
      emit(char);
      i += 1;
      if (char === ')' || char === ']' || char === '}') prev = 'value';
      else if (char === '+' && src[i] === '+' && src[i - 2] === '+') prev = 'value';
      else if (char === '-' && src[i] === '-' && src[i - 2] === '-') prev = 'value';
      else prev = 'op';
      prevWord = '';
    }
  };

  if (src.startsWith('#!')) {
    const newline = src.indexOf('\n');
    const end = newline === -1 ? length : newline + 1;
    emit(src.slice(0, end));
    i = end;
  }
  scanCode(false);

  return { code: out.replace(/\n+$/, '\n'), comments };
}

export function findComments(source) {
  return analyzeSource(source).comments;
}

export function stripComments(source) {
  return analyzeSource(source).code;
}
