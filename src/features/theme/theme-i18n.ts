import { slWindow } from '../types.ts';

const en: Record<string, string> = {
  theme_export_btn: 'Export theme',
  theme_export_btn_title: 'Export as a .themelab file',
  theme_exported_toast: 'Theme exported.',
  theme_import_btn: 'Import theme',
  theme_import_btn_title: 'Import a .themelab file',
  theme_imported_toast: 'Theme imported and applied.',
  theme_import_error_toast: 'Could not import this theme file.',
  theme_create_desc: 'Create a theme or import a .themelab file.'
};

slWindow.StudioLab?.i18n?.extendTranslations?.({ en });
