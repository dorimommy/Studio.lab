import { createJSX, scope } from '../core.ts';
import {
  evaluateExpression,
  LIMITS,
  type AnswerDocument,
  type ChartBlock,
  type ExpressionNode,
  type FormBlock,
  type FormField,
  type TableBlock,
  type TableColumn,
  type TableColumnFormat
} from './schema.ts';

export interface RenderOptions {
  document?: Document;
  state?: Record<string, {
    values?: Record<string, string | number | boolean | null>;
    sort?: { key: string; direction: 1 | -1 };
    open?: boolean;
  }>;
  onChange?: (change: {
    blockId: string;
    values?: Record<string, string | number | boolean | null>;
    sort?: { key: string; direction: 1 | -1 };
    open?: boolean;
  }) => void;
}

export interface RenderedDocument {
  element: HTMLElement;
  getState(): Record<string, any>;
  dispose(): void;
}

let nextAnswerId = 0;

function numericText(value: unknown, format: TableColumnFormat = 'number'): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return value == null ? '' : String(value);
  if (format !== 'percent' && value !== 0 && Math.abs(value) < 1e-6) return String(value);
  return new Intl.NumberFormat(undefined, {
    style: format === 'percent' ? 'percent' : 'decimal',
    maximumFractionDigits: 20,
  }).format(value);
}

function cellText(value: unknown, format: TableColumnFormat): string {
  if (value == null) return '';
  if (format === 'number' || format === 'percent') return numericText(value, format);
  return typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value);
}

export function renderDocument(answer: AnswerDocument, options: RenderOptions = {}): RenderedDocument {
  const doc = options.document || globalThis.document;
  const { h } = createJSX(doc);
  const lifecycle = scope();
  const prefix = `sl-answer-${++nextAnswerId}`;
  const formStates: Record<string, Record<string, string | number | boolean | null>> = Object.create(null);
  const tableStates: Record<string, { key: string; direction: 1 | -1 }> = Object.create(null);
  const disclosureStates: Record<string, boolean> = Object.create(null);
  const root = (<section className="sl-interactive-answer" />) as HTMLElement;
  const blockHeadingTag = answer.title ? 'h3' : 'h2';
  let nextLocalId = 0;

  function id(): string { return `${prefix}-${++nextLocalId}`; }

  function blockShell(block: { type: string; title?: string }, fallback: string) {
    const headingId = id();
    const heading = h(blockHeadingTag, { id: headingId, className: 'sl-answer-heading' }, block.title || fallback) as HTMLElement;
    const section = (
      <section className={`sl-answer-block sl-answer-${block.type}`} aria-labelledby={headingId}>
        {heading}
      </section>
    ) as HTMLElement;
    return { section, heading };
  }

  function table(
    columns: TableColumn[],
    rows: Record<string, string | number | boolean | null>[],
    name: string,
    { sortable = true, showCaption = false, exactNumbers = false, stateKey }: {
      sortable?: boolean;
      showCaption?: boolean;
      exactNumbers?: boolean;
      stateKey?: string;
    } = {}
  ): HTMLElement {
    const body = (<tbody />) as HTMLElement;
    const headerRow = (<tr />) as HTMLElement;
    const restored = stateKey ? options.state?.[stateKey]?.sort : undefined;
    let sortedColumn: string | null = columns.some(column => column.key === restored?.key) ? (restored?.key ?? null) : null;
    let direction: 1 | -1 = restored?.direction === -1 ? -1 : 1;
    const headers: Array<{ th: HTMLElement; button: HTMLButtonElement; arrow: HTMLElement; column: TableColumn }> = [];
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

    function drawRows(data: Record<string, string | number | boolean | null>[]): void {
      body.replaceChildren();
      for (const row of data) {
        const tr = (
          <tr>
            {columns.map(column => {
              const value = exactNumbers && typeof row[column.key] === 'number'
                ? String(row[column.key])
                : cellText(row[column.key], column.format);
              return <td className={column.format === 'text' ? '' : 'sl-answer-numeric'}>{value}</td>;
            })}
          </tr>
        ) as HTMLElement;
        body.append(tr);
      }
    }

    function applySort(): void {
      const column = columns.find(candidate => candidate.key === sortedColumn);
      if (!column) return drawRows(rows);
      const ordered = rows.map((row, index) => ({ row, index }));
      ordered.sort((a, b) => {
        const left = a.row[column.key];
        const right = b.row[column.key];
        if (left == null || right == null) {
          if (left == null && right == null) return a.index - b.index;
          return left == null ? 1 : -1;
        }
        const result = typeof left === 'number' && typeof right === 'number'
          ? left - right
          : collator.compare(String(left), String(right));
        return (result * direction) || (a.index - b.index);
      });
      for (const header of headers) {
        if (header.column.key === sortedColumn) {
          header.th.setAttribute('aria-sort', direction === 1 ? 'ascending' : 'descending');
          header.arrow.textContent = direction === 1 ? '\u2191' : '\u2193';
          header.button.setAttribute('aria-label', `Sort by ${header.column.label}, ${direction === 1 ? 'descending' : 'ascending'}`);
        } else {
          header.th.removeAttribute('aria-sort');
          header.arrow.textContent = '\u2195';
          header.button.setAttribute('aria-label', `Sort by ${header.column.label}, ascending`);
        }
      }
      if (stateKey && sortedColumn) tableStates[stateKey] = { key: sortedColumn, direction };
      drawRows(ordered.map(item => item.row));
    }

    for (const column of columns) {
      const th = (<th scope="col" className={column.format !== 'text' ? 'sl-answer-numeric' : undefined} />) as HTMLElement;
      if (sortable && rows.length > 1) {
        const arrow = (<span className="sl-answer-sort-direction" aria-hidden="true">{'\u2195'}</span>) as HTMLElement;
        const button = (
          <button type="button" className="sl-answer-sort" aria-label={`Sort by ${column.label}, ascending`}>
            <span>{column.label}</span>
            {arrow}
          </button>
        ) as HTMLButtonElement;
        th.append(button);
        headers.push({ th, button, arrow, column });
        lifecycle.on(button, 'click', () => {
          direction = sortedColumn === column.key ? (direction === 1 ? -1 : 1) : 1;
          sortedColumn = column.key;
          applySort();
          if (stateKey) options.onChange?.({ blockId: stateKey, sort: { ...tableStates[stateKey] } });
        });
      } else {
        th.textContent = column.label;
      }
      headerRow.append(th);
    }

    applySort();
    return (
      <div
        className="sl-answer-table-scroll"
        role="region"
        aria-label={`${name}. Scroll horizontally for more columns.`}
        tabIndex={0}
      >
        <table className="sl-answer-table">
          <caption className={showCaption ? 'sl-answer-caption' : 'sl-answer-sr-only'}>{name}</caption>
          <thead>{headerRow}</thead>
          {body}
        </table>
      </div>
    ) as HTMLElement;
  }

  function renderTable(block: TableBlock): HTMLElement {
    const { section } = blockShell(block, 'Table');
    if (!block.rows.length) {
      section.append(<p className="sl-answer-note">This answer contains table columns without rows. View the source for its data.</p>);
    } else {
      section.append(table(block.columns, block.rows, block.title || 'Answer table', { stateKey: block.id }));
    }
    return section;
  }

  function renderChart(block: ChartBlock): HTMLElement {
    const { section, heading } = blockShell(block, block.kind === 'line' ? 'Line chart' : 'Bar chart');
    if (!block.data.length) {
      section.append(<p className="sl-answer-note">This answer contains a chart without data points. View the source for its data.</p>);
      return section;
    }
    const descriptionId = id();
    const graphic = (
      <svg
        viewBox="0 0 640 288"
        class="sl-answer-chart"
        role="img"
        aria-labelledby={heading.id}
        aria-describedby={descriptionId}
      />
    ) as SVGElement;
    const values = block.data.map(point => point.value);
    let minimum = Math.min(0, ...values);
    let maximum = Math.max(0, ...values);
    if (minimum === maximum) maximum = minimum + 1;
    const extent = maximum - minimum;
    const compactNumber = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
    let lastWidth = 0;

    function drawChart(availableWidth: number): void {
      const viewWidth = Math.max(160, Math.min(4096, Math.round(availableWidth)));
      if (viewWidth === lastWidth) return;
      lastWidth = viewWidth;
      const left = viewWidth < 400 ? 64 : 84;
      const right = viewWidth - 20;
      const top = 16;
      const bottom = viewWidth < 400 ? 208 : 232;
      graphic.setAttribute('viewBox', `0 0 ${viewWidth} ${bottom + 56}`);
      graphic.replaceChildren(
        <desc id={descriptionId}>
          {`${block.kind === 'line' ? 'Line' : 'Bar'} chart with ${block.data.length} data points. Open View data below for exact values.`}
        </desc>
      );
      const y = (value: number) => bottom - ((value - minimum) / extent) * (bottom - top);
      const zero = y(0);
      const labelCount = Math.min(block.data.length, 6, Math.max(2, Math.floor((right - left) / 110)));
      const labelEvery = Math.max(1, Math.ceil(block.data.length / labelCount));
      const labelLength = Math.max(4, Math.min(14, Math.floor((right - left) / labelCount / 7)));
      const shortNumber = (value: number) => value !== 0 && Math.abs(value) < 0.001 ? value.toExponential(0) : compactNumber.format(value);
      for (let tick = 0; tick <= 4; tick++) {
        const value = minimum + extent * tick / 4;
        const position = y(value);
        graphic.append(<line x1={left} x2={right} y1={position} y2={position} class="sl-answer-chart-grid" />);
        graphic.append(<text x={left - 10} y={position + 4} text-anchor="end" class="sl-answer-chart-label">{shortNumber(value)}</text>);
      }
      graphic.append(<line x1={left} x2={right} y1={zero} y2={zero} class="sl-answer-chart-baseline" />);
      const width = right - left;
      const band = width / block.data.length;
      const x = (index: number) => block.kind === 'bar'
        ? left + band * (index + 0.5)
        : block.data.length === 1 ? left + width / 2 : left + width * index / (block.data.length - 1);
      if (block.kind === 'line') {
        const points = block.data.map((point, index) => `${x(index)},${y(point.value)}`).join(' ');
        graphic.append(<polyline points={points} class="sl-answer-chart-line" />);
      }
      block.data.forEach((point, index) => {
        const mark = block.kind === 'bar'
          ? (
            <rect
              x={x(index) - band * 0.32}
              y={Math.min(zero, y(point.value))}
              width={band * 0.64}
              height={Math.abs(y(point.value) - zero)}
              rx={2}
              class="sl-answer-chart-bar"
            >
              <title>{`${point.label}: ${numericText(point.value)}`}</title>
            </rect>
          )
          : (
            <circle cx={x(index)} cy={y(point.value)} r={3.5} class="sl-answer-chart-point">
              <title>{`${point.label}: ${numericText(point.value)}`}</title>
            </circle>
          );
        graphic.append(mark);
        if (index % labelEvery === 0 || index === block.data.length - 1) {
          const label = point.label.length > labelLength ? `${point.label.slice(0, labelLength - 1)}\u2026` : point.label;
          const anchor = x(index) > right - 60 ? 'end' : x(index) < left + 30 ? 'start' : 'middle';
          graphic.append(
            <text x={x(index)} y={bottom + 24} text-anchor={anchor} class="sl-answer-chart-label">
              {label}
              <title>{point.label}</title>
            </text>
          );
        }
      });
    }

    drawChart(640);
    const axisLabels = [block.xLabel && `Horizontal: ${block.xLabel}`, block.yLabel && `Vertical: ${block.yLabel}`].filter(Boolean);
    const figure = (
      <figure className="sl-answer-chart-figure">
        {graphic}
        {axisLabels.length ? <figcaption className="sl-answer-chart-axes">{axisLabels.join('. ')}</figcaption> : null}
      </figure>
    ) as HTMLElement;

    const Resize = doc.defaultView?.ResizeObserver || globalThis.ResizeObserver;
    if (typeof Resize === 'function') {
      const observer = new Resize(entries => {
        if (lifecycle.disposed) return;
        const width = entries[0]?.contentRect.width;
        if (Number.isFinite(width) && width > 0) drawChart(width);
      });
      lifecycle.observe(observer, figure, {});
    }

    const details = (
      <details className="sl-answer-data" open={options.state?.[block.id]?.open === true}>
        <summary className="sl-answer-disclosure">View data</summary>
        {table(
          [
            { key: 'label', label: block.xLabel || 'Label', format: 'text' },
            { key: 'value', label: block.yLabel || 'Value', format: 'number' },
          ],
          block.data.map(pt => ({ label: pt.label, value: pt.value })),
          `${block.title || 'Chart'} exact data`,
          { exactNumbers: true, stateKey: block.id }
        )}
      </details>
    ) as HTMLDetailsElement;
    disclosureStates[block.id] = details.open;
    lifecycle.on(details, 'toggle', () => {
      disclosureStates[block.id] = details.open;
      options.onChange?.({ blockId: block.id, open: details.open });
    });

    section.append(figure, details);
    return section;
  }

  function renderForm(block: FormBlock): HTMLElement {
    const { section } = blockShell(block, 'Calculator');
    const values: Record<string, string | number | boolean | null> = Object.create(null);
    const inputs: Array<{ field: FormField; input: HTMLInputElement | HTMLSelectElement; error: HTMLElement }> = [];
    const outputs: Array<{ node: HTMLElement; expression: ExpressionNode }> = [];
    const fields = (<div className="sl-answer-fields" />) as HTMLElement;
    const restored = options.state?.[block.id]?.values;
    const noticeId = id();
    const notice = (<p id={noticeId} className="sl-answer-note">Values stay in this answer.</p>) as HTMLElement;
    const form = (<form className="sl-answer-form" noValidate aria-describedby={noticeId} />) as HTMLFormElement;

    function initialValue(field: FormField): string | number | boolean | null {
      const value = restored?.[field.key];
      if (field.type === 'checkbox') return typeof value === 'boolean' ? value : field.value;
      if (field.type === 'number') {
        if (value === null) return null;
        if (typeof value !== 'number' || !Number.isFinite(value)) return field.value;
        return Math.min(field.max ?? Infinity, Math.max(field.min ?? -Infinity, value));
      }
      if (field.type === 'select') return field.options.some(option => option.value === value) ? (value as string) : field.value;
      return typeof value === 'string' ? value.slice(0, 2000) : field.value;
    }

    function updateOutputs(): void {
      for (const output of outputs) {
        const value = evaluateExpression(output.expression, values);
        output.node.textContent = value === null ? 'Enter valid values to calculate.' : numericText(value);
        output.node.classList.toggle('sl-answer-output-empty', value === null);
      }
      formStates[block.id] = { ...values };
    }

    for (const field of block.fields) {
      const fieldId = id();
      let input: HTMLInputElement | HTMLSelectElement;
      if (field.type === 'select') {
        input = (
          <select id={fieldId} name={field.key} className="sl-answer-input" autocomplete="off">
            {field.options.map(choice => <option value={choice.value}>{choice.label}</option>)}
          </select>
        ) as HTMLSelectElement;
      } else {
        input = (
          <input
            id={fieldId}
            name={field.key}
            type={field.type}
            className={field.type === 'checkbox' ? 'sl-answer-checkbox' : 'sl-answer-input'}
            autocomplete="off"
            step={field.type === 'number' ? (field.step === undefined ? 'any' : String(field.step)) : undefined}
            min={field.type === 'number' ? String(field.min ?? -LIMITS.number) : undefined}
            max={field.type === 'number' ? String(field.max ?? LIMITS.number) : undefined}
            inputMode={field.type === 'number' ? 'decimal' : undefined}
            maxLength={field.type === 'text' ? 2000 : undefined}
          />
        ) as HTMLInputElement;
      }

      values[field.key] = initialValue(field);
      if (field.type === 'checkbox') (input as HTMLInputElement).checked = Boolean(values[field.key]);
      else input.value = values[field.key] === null ? '' : String(values[field.key]);
      if (field.type === 'number' && values[field.key] !== null && !input.validity.valid) {
        values[field.key] = field.value;
        input.value = String(field.value);
      }

      const errorId = id();
      const error = (<span id={errorId} className="sl-answer-field-error" hidden />) as HTMLElement;
      let hint: HTMLElement | null = null;
      if (field.type === 'number') {
        const constraints: string[] = [];
        if (field.min !== undefined) constraints.push(`Minimum ${numericText(field.min)}`);
        if (field.max !== undefined) constraints.push(`Maximum ${numericText(field.max)}`);
        if (field.step !== undefined) constraints.push(`Step ${numericText(field.step)}`);
        if (constraints.length) {
          const hintId = id();
          hint = (<span id={hintId} className="sl-answer-field-hint">{constraints.join('. ')}</span>) as HTMLElement;
          input.setAttribute('aria-describedby', `${hintId} ${errorId}`);
        } else {
          input.setAttribute('aria-describedby', errorId);
        }
      } else {
        input.setAttribute('aria-describedby', errorId);
      }

      const setValue = (): void => {
        if (field.type === 'number') {
          const value = input.value.trim() === '' ? null : Number(input.value);
          const valid = value !== null && Number.isFinite(value) && input.validity.valid;
          values[field.key] = valid ? value : null;
          input.setAttribute('aria-invalid', valid ? 'false' : 'true');
          error.hidden = valid;
          error.textContent = valid ? '' : input.validationMessage || 'Enter a number within this field\u2019s limits.';
        } else {
          values[field.key] = field.type === 'checkbox' ? (input as HTMLInputElement).checked : input.value;
        }
        updateOutputs();
        options.onChange?.({ blockId: block.id, values: { ...values } });
      };
      lifecycle.on(input, field.type === 'checkbox' || field.type === 'select' ? 'change' : 'input', setValue);

      const wrapper = (
        <div className={field.type === 'checkbox' ? 'sl-answer-field sl-answer-checkbox-field' : 'sl-answer-field'}>
          {field.type === 'checkbox'
            ? <label className="sl-answer-label" htmlFor={fieldId}>{input}<span>{field.label}</span></label>
            : [<label className="sl-answer-label" htmlFor={fieldId}>{field.label}</label>, input]}
          {hint}
          {error}
        </div>
      ) as HTMLElement;
      fields.append(wrapper);
      inputs.push({ field, input, error });
    }

    form.append(fields);
    if (block.outputs.length) {
      const resultGroup = (<dl className="sl-answer-outputs" aria-live="polite" aria-atomic="false" />) as HTMLElement;
      for (const result of block.outputs) {
        const valueNode = (<dd className="sl-answer-output-value" />) as HTMLElement;
        resultGroup.append(
          <div className="sl-answer-output">
            <dt className="sl-answer-output-label">{result.label}</dt>
            {valueNode}
          </div>
        );
        outputs.push({ node: valueNode, expression: result.expression });
      }
      form.append(resultGroup);
    }

    const reset = (<button type="button" className="sl-answer-button">Reset values</button>) as HTMLButtonElement;
    lifecycle.on(reset, 'click', () => {
      for (const { field, input, error } of inputs) {
        values[field.key] = field.value;
        if (field.type === 'checkbox') (input as HTMLInputElement).checked = field.value;
        else input.value = String(field.value);
        input.removeAttribute('aria-invalid');
        error.hidden = true;
        error.textContent = '';
      }
      updateOutputs();
      options.onChange?.({ blockId: block.id, values: { ...values } });
    });
    lifecycle.on(form, 'submit', event => {
      event.preventDefault();
      event.stopPropagation();
    });
    lifecycle.on(form, 'keydown', event => event.stopPropagation());

    form.append(
      <div className="sl-answer-form-footer">
        {notice}
        {reset}
      </div>
    );
    section.append(form);
    updateOutputs();
    return section;
  }

  if (answer.title) {
    const headingId = id();
    root.setAttribute('aria-labelledby', headingId);
    root.append(<h2 id={headingId} className="sl-answer-title">{answer.title}</h2>);
  } else {
    root.setAttribute('aria-label', 'Interactive answer');
  }
  for (const block of answer.blocks) {
    if (block.type === 'text') root.append(<p className="sl-answer-text">{block.text}</p>);
    else if (block.type === 'table') root.append(renderTable(block));
    else if (block.type === 'chart') root.append(renderChart(block));
    else if (block.type === 'form') root.append(renderForm(block));
  }

  return {
    element: root,
    getState() {
      const state: Record<string, any> = {};
      for (const [key, values] of Object.entries(formStates)) state[key] = { values: { ...values } };
      for (const [key, sort] of Object.entries(tableStates)) state[key] = { ...state[key], sort: { ...sort } };
      for (const [key, open] of Object.entries(disclosureStates)) state[key] = { ...state[key], open };
      return state;
    },
    dispose() {
      lifecycle.dispose();
      root.remove();
    },
  };
}
