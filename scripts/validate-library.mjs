import { loadLibrary, validateLibrary } from './lib/library.mjs';

const library = loadLibrary();
const errors = validateLibrary(library);

if (errors.length > 0) {
  console.error('解释库校验失败：');
  for (const error of errors) {
    console.error(`- ${error}`);
  }
  process.exit(1);
}

const approved = library.ingredients.filter((item) => item.status === 'approved').length;
const draft = library.ingredients.filter((item) => item.status === 'draft').length;
console.log(`解释库校验通过：${library.ingredients.length} 条（approved ${approved}，draft ${draft}），来源 ${library.sources.length} 条`);
