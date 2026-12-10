import { describe, expect, it } from 'vitest';
import { htmlDoWidget } from '../../../api/conexoes';

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

describe('htmlDoWidget', () => {
  it('não tem script inline: o srcdoc herda a CSP, que não libera inline', () => {
    const doc = parse(htmlDoWidget('tok-123'));
    const scripts = Array.from(doc.querySelectorAll('script'));
    expect(scripts.length).toBeGreaterThan(0);
    for (const s of scripts) {
      expect(s.getAttribute('src')).toBeTruthy();
      expect(s.textContent?.trim()).toBe('');
    }
    expect(scripts.map((s) => s.getAttribute('src'))).toContain('/pluggy-frame.js');
  });

  it('leva o token e o item a renovar no data-cfg', () => {
    const doc = parse(htmlDoWidget('tok-123', 'item-9'));
    const cfg = JSON.parse(doc.getElementById('pluggy-container')!.getAttribute('data-cfg')!);
    expect(cfg).toEqual({ connectToken: 'tok-123', updateItem: 'item-9' });
  });

  it('um token hostil não sai do atributo nem vira elemento', () => {
    const hostil = `"><script>alert(1)</script><img src=x onerror=alert(2)>'&`;
    const html = htmlDoWidget(hostil);
    const doc = parse(html);

    // O valor volta inteiro e intacto pelo atributo…
    const cfg = JSON.parse(doc.getElementById('pluggy-container')!.getAttribute('data-cfg')!);
    expect(cfg.connectToken).toBe(hostil);
    // …e nada dele virou nó do documento.
    expect(doc.querySelectorAll('img').length).toBe(0);
    expect(Array.from(doc.querySelectorAll('script')).every((s) => s.getAttribute('src'))).toBe(true);
    expect(html).not.toContain('<script>alert');
  });
});
