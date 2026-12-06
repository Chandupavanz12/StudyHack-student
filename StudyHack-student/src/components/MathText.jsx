import React from 'react';
import { StyleSheet, Text } from 'react-native';

const SUP_MAP = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴',
  '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
  '+': '⁺', '-': '⁻', '=': '⁼', '(': '⁽', ')': '⁾',
  'n': 'ⁿ', 'i': 'ⁱ', 'a': 'ᵃ', 'b': 'ᵇ', 'c': 'ᶜ',
  'd': 'ᵈ', 'e': 'ᵉ', 'f': 'ᶠ', 'g': 'ᵍ', 'h': 'ʰ',
  'j': 'ʲ', 'k': 'ᵏ', 'l': 'ˡ', 'm': 'ᵐ', 'o': 'ᵒ',
  'p': 'ᵖ', 'r': 'ʳ', 's': 'ˢ', 't': 'ᵗ', 'u': 'ᵘ',
  'v': 'ᵛ', 'w': 'ʷ', 'x': 'ˣ', 'y': 'ʸ', 'z': 'ᶻ',
};

const SUB_MAP = {
  '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄',
  '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉',
  '+': '₊', '-': '₋', '=': '₌', '(': '₍', ')': '₎',
  'a': 'ₐ', 'e': 'ₑ', 'h': 'ₕ', 'i': 'ᵢ', 'j': 'ⱼ',
  'k': 'ₖ', 'l': 'ₗ', 'm': 'ₘ', 'n': 'ₙ', 'o': 'ₒ',
  'p': 'ₚ', 'r': 'ᵣ', 's': 'ₛ', 't': 'ₜ', 'u': 'ᵤ',
  'v': 'ᵥ', 'x': 'ₓ',
};

const LATEX_SYMBOLS = [
  [/\\times\b/g, '×'],
  [/\\cdot\b/g, '·'],
  [/\\div\b/g, '÷'],
  [/\\pm\b/g, '±'],
  [/\\mp\b/g, '∓'],
  [/\\leq\b|\\le\b/g, '≤'],
  [/\\geq\b|\\ge\b/g, '≥'],
  [/\\neq\b|\\ne\b/g, '≠'],
  [/\\approx\b/g, '≈'],
  [/\\equiv\b/g, '≡'],
  [/\\infty\b/g, '∞'],
  [/\\propto\b/g, '∝'],
  [/\\alpha\b/g, 'α'],
  [/\\beta\b/g, 'β'],
  [/\\gamma\b/g, 'γ'],
  [/\\delta\b/g, 'δ'],
  [/\\Delta\b/g, 'Δ'],
  [/\\theta\b/g, 'θ'],
  [/\\lambda\b/g, 'λ'],
  [/\\mu\b/g, 'μ'],
  [/\\pi\b/g, 'π'],
  [/\\rho\b/g, 'ρ'],
  [/\\sigma\b/g, 'σ'],
  [/\\omega\b/g, 'ω'],
  [/\\Omega\b/g, 'Ω'],
  [/\\degree\b|\\circ\b/g, '°'],
  [/\\rightarrow\b|\\to\b/g, '→'],
  [/\\leftarrow\b/g, '←'],
  [/\\leftrightarrow\b/g, '↔'],
  [/\\Rightarrow\b/g, '⇒'],
  [/\\Leftarrow\b/g, '⇐'],
];

function cleanLatexSegment(raw) {
  let s = String(raw || '');
  s = s.replace(/\\(?:text|mathrm|mathbf|mathit)\{([^{}]*)\}/g, '$1');
  s = s.replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, '($1)/($2)');
  s = s.replace(/\\sqrt\{([^{}]*)\}/g, '√($1)');
  for (const [re, rep] of LATEX_SYMBOLS) {
    s = s.replace(re, rep);
  }
  s = s.replace(/\\([a-zA-Z]+)/g, '$1');
  return s;
}

function toScriptUnicode(str, map) {
  const chars = [...String(str || '')];
  if (chars.every((ch) => ch === ' ' || map[ch])) {
    return chars.map((ch) => (ch === ' ' ? ' ' : map[ch])).join('');
  }
  return null;
}

function parseMathTokens(input) {
  let text = String(input || '');
  text = text.replace(/\\\(([\s\S]*?)\\\)/g, (_, inner) => cleanLatexSegment(inner));
  text = text.replace(/\\\[([\s\S]*?)\\\]/g, (_, inner) => cleanLatexSegment(inner));
  text = text.replace(/\$\$([\s\S]*?)\$\$/g, (_, inner) => cleanLatexSegment(inner));
  text = text.replace(/\$([^$\n]+?)\$/g, (_, inner) => cleanLatexSegment(inner));
  for (const [re, rep] of LATEX_SYMBOLS) {
    text = text.replace(re, rep);
  }

  const tokens = [];
  const regex = /(\^\{([^{}]+)\}|\^([A-Za-z0-9+\-=()])|_\{([^{}]+)\}|_([A-Za-z0-9+\-=()]))/g;
  let lastIndex = 0;
  let m;

  while ((m = regex.exec(text)) !== null) {
    if (m.index > lastIndex) {
      tokens.push({ kind: 'text', value: text.slice(lastIndex, m.index) });
    }
    if (m[2] !== undefined || m[3] !== undefined) {
      const val = m[2] !== undefined ? m[2] : m[3];
      tokens.push({ kind: 'sup', value: val });
    } else if (m[4] !== undefined || m[5] !== undefined) {
      const val = m[4] !== undefined ? m[4] : m[5];
      tokens.push({ kind: 'sub', value: val });
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    tokens.push({ kind: 'text', value: text.slice(lastIndex) });
  }
  return tokens;
}

export default function MathText({ children, style, numberOfLines }) {
  const raw = typeof children === 'string' ? children : Array.isArray(children) ? children.join('') : String(children ?? '');
  const tokens = parseMathTokens(raw);
  const flatStyle = StyleSheet.flatten(style) || {};
  const baseFontSize = Number(flatStyle.fontSize || 15);
  const scriptSize = Math.max(10, Math.round(baseFontSize * 0.72));

  return (
    <Text style={style} numberOfLines={numberOfLines}>
      {tokens.map((tok, i) => {
        if (tok.kind === 'text') return tok.value;
        if (tok.kind === 'sup') {
          const uni = toScriptUnicode(tok.value, SUP_MAP);
          if (uni) return uni;
          return (
            <Text key={i} style={{ fontSize: scriptSize, lineHeight: Math.round(baseFontSize * 0.9) }}>
              {tok.value}
            </Text>
          );
        }
        const uni = toScriptUnicode(tok.value, SUB_MAP);
        if (uni) return uni;
        return (
          <Text key={i} style={{ fontSize: scriptSize, lineHeight: Math.round(baseFontSize * 1.1) }}>
            {tok.value}
          </Text>
        );
      })}
    </Text>
  );
}
