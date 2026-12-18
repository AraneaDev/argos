/**
 * Unit tests for RedactionManager and redaction patterns
 */

import { RedactionManager, RedactionPatterns } from '../../src/classes/RedactionManager.js';
import type {
  DatabaseRedactionConfig,
  FieldRedactionRule,
  QueryResult,
} from '../../src/types/index.js';

// Redact one row the way a legacy profile redacts each matching field.
const redactOne = (manager: RedactionManager, row: Record<string, unknown>) => ({
  redacted: Object.fromEntries(
    Object.entries(row).map(([name, value]) => {
      const rule = manager.shouldRedactField(name);
      return [name, rule ? manager.applyRedaction(value, rule) : value];
    })
  ),
});

describe('RedactionPatterns', () => {
  describe('fullMask', () => {
    it('should mask entire string with asterisks', () => {
      expect(RedactionPatterns.fullMask('sensitive')).toBe('*********');
      expect(RedactionPatterns.fullMask('test', '#')).toBe('####');
      expect(RedactionPatterns.fullMask('')).toBe('');
    });

    it('should limit mask length to 10 characters', () => {
      expect(RedactionPatterns.fullMask('verylongsentivedata')).toBe('**********');
    });
  });

  describe('partialMaskEmail', () => {
    it('should partially mask email addresses', () => {
      expect(RedactionPatterns.partialMaskEmail('john.doe@example.com')).toBe(
        'j******.e@*****.com'
      );
      expect(RedactionPatterns.partialMaskEmail('a@b.co')).toBe('a@*.co');
      expect(RedactionPatterns.partialMaskEmail('test@domain.org')).toBe('t**t@*****.org');
    });

    it('should handle invalid email formats', () => {
      expect(RedactionPatterns.partialMaskEmail('not-an-email')).toBe('**********'); // 12 chars -> 10 chars (fullMask limit)
      expect(RedactionPatterns.partialMaskEmail('missing@')).toBe('********'); // 8 chars -> 8 chars
    });
  });

  describe('partialMaskPhone', () => {
    it('should partially mask phone numbers', () => {
      expect(RedactionPatterns.partialMaskPhone('(555) 123-4567')).toBe('(***)***-4567');
      expect(RedactionPatterns.partialMaskPhone('555-123-4567')).toBe('***-***-4567');
      expect(RedactionPatterns.partialMaskPhone('+1-555-123-4567')).toBe('+*-***-***-4567');
    });

    it('should handle short numbers', () => {
      expect(RedactionPatterns.partialMaskPhone('123-4567')).toBe('***-4567');
      expect(RedactionPatterns.partialMaskPhone('123')).toBe('***');
    });
  });

  describe('smartPartialMask', () => {
    it('should detect and mask emails appropriately', () => {
      const result = RedactionPatterns.smartPartialMask('user@domain.com');
      expect(result).toContain('@');
      expect(result).toContain('.com');
      expect(result).toContain('*');
    });

    it('should detect and mask phone numbers', () => {
      const result = RedactionPatterns.smartPartialMask('555-123-4567');
      expect(result).toContain('4567');
      expect(result).toContain('*');
    });

    it('should use generic masking for other strings', () => {
      expect(RedactionPatterns.smartPartialMask('sensitive')).toBe('s*******e');
      expect(RedactionPatterns.smartPartialMask('ab')).toBe('**');
    });
  });
});

describe('RedactionManager', () => {
  let redactionManager: RedactionManager;

  beforeEach(() => {
    const config: DatabaseRedactionConfig = {
      enabled: true,
      rules: [
        {
          field_pattern: 'email',
          pattern_type: 'exact',
          redaction_type: 'partial_mask',
          preserve_format: true,
        },
        {
          field_pattern: '*phone*',
          pattern_type: 'wildcard',
          redaction_type: 'full_mask',
        },
        {
          field_pattern: 'ssn',
          pattern_type: 'exact',
          redaction_type: 'replace',
          replacement_text: '[SSN_REDACTED]',
        },
      ],
      log_redacted_access: false,
      case_sensitive_matching: false,
    };

    redactionManager = new RedactionManager(config);
  });

  // Each of these settings is off unless the configuration turns it on. The
  // case-sensitivity one matters most: flipped, a '*email*' rule would stop
  // matching a column named 'Email' and the value would come back in the clear.
  describe('settings default to off', () => {
    it('should keep matching case-insensitively by default', () => {
      const manager = new RedactionManager({
        enabled: true,
        rules: [
          { field_pattern: '*email*', pattern_type: 'wildcard', redaction_type: 'full_mask' },
        ] as FieldRedactionRule[],
      } as DatabaseRedactionConfig);

      expect(manager.shouldRedactField('Email')).toBeTruthy();
      expect(manager.shouldRedactField('USER_EMAIL')).toBeTruthy();
    });
  });

  describe('shouldRedactField', () => {
    it('should match exact field names', () => {
      const rule = redactionManager.shouldRedactField('email');
      expect(rule).toBeTruthy();
      expect(rule?.redaction_type).toBe('partial_mask');
    });

    it('should match wildcard patterns', () => {
      const rule1 = redactionManager.shouldRedactField('user_phone');
      const rule2 = redactionManager.shouldRedactField('phone_number');
      const rule3 = redactionManager.shouldRedactField('mobile_phone_primary');

      expect(rule1).toBeTruthy();
      expect(rule2).toBeTruthy();
      expect(rule3).toBeTruthy();
      expect(rule1?.redaction_type).toBe('full_mask');
    });

    // Only '*' is a wildcard. Every other regex metacharacter has to be matched
    // literally, or a rule containing one either matches the wrong fields or,
    // worse, throws while building its regex and silently protects nothing.
    it.each([
      ['?', '?ssn'],
      ['.', 'a.b'],
      ['+', 'a+b'],
      ['(', 'a(b'],
      ['[', 'a[b'],
    ])('should treat %s in a pattern as a literal character', (_label, field) => {
      const manager = new RedactionManager({
        enabled: true,
        rules: [
          { field_pattern: field, pattern_type: 'wildcard', redaction_type: 'full_mask' },
        ] as FieldRedactionRule[],
      } as DatabaseRedactionConfig);

      expect(manager.shouldRedactField(field)).toBeTruthy();
    });

    it('should not let a literal metacharacter match a different field', () => {
      const manager = new RedactionManager({
        enabled: true,
        rules: [
          { field_pattern: 'a.b', pattern_type: 'wildcard', redaction_type: 'full_mask' },
        ] as FieldRedactionRule[],
      } as DatabaseRedactionConfig);

      expect(manager.shouldRedactField('axb')).toBeNull();
    });

    it('should not match non-matching fields', () => {
      const rule = redactionManager.shouldRedactField('username');
      expect(rule).toBeNull();
    });

    it('should handle case insensitive matching by default', () => {
      const rule = redactionManager.shouldRedactField('EMAIL');
      expect(rule).toBeTruthy();
    });
  });

  describe('Regex pattern matching', () => {
    it('should match fields using regex patterns', () => {
      const config: DatabaseRedactionConfig = {
        enabled: true,
        rules: [
          {
            field_pattern: '^secret_.*',
            pattern_type: 'regex',
            redaction_type: 'full_mask',
          },
        ],
      };

      const manager = new RedactionManager(config);
      const rule = manager.shouldRedactField('secret_key');
      expect(rule).toBeTruthy();
      expect(rule?.redaction_type).toBe('full_mask');
    });

    it('should not match non-matching regex fields', () => {
      const config: DatabaseRedactionConfig = {
        enabled: true,
        rules: [
          {
            field_pattern: '^secret_.*',
            pattern_type: 'regex',
            redaction_type: 'full_mask',
          },
        ],
      };

      const manager = new RedactionManager(config);
      const rule = manager.shouldRedactField('public_key');
      expect(rule).toBeNull();
    });

    it('should handle invalid regex patterns gracefully', () => {
      const config: DatabaseRedactionConfig = {
        enabled: true,
        rules: [
          {
            field_pattern: '[invalid(regex',
            pattern_type: 'regex',
            redaction_type: 'full_mask',
          },
        ],
      };

      const manager = new RedactionManager(config);
      const rule = manager.shouldRedactField('test');
      expect(rule).toBeNull();
    });

    it('should respect case sensitivity for regex', () => {
      const config: DatabaseRedactionConfig = {
        enabled: true,
        rules: [
          {
            field_pattern: '^Secret$',
            pattern_type: 'regex',
            redaction_type: 'full_mask',
          },
        ],
        case_sensitive_matching: true,
      };

      const manager = new RedactionManager(config);
      expect(manager.shouldRedactField('Secret')).toBeTruthy();
      expect(manager.shouldRedactField('secret')).toBeNull();
    });
  });

  describe('Custom redaction type', () => {
    it('should apply custom pattern replacement', () => {
      const config: DatabaseRedactionConfig = {
        enabled: true,
        rules: [
          {
            field_pattern: 'data',
            pattern_type: 'exact',
            redaction_type: 'custom',
            custom_pattern: '\\d+',
            replacement_text: '[NUM]',
          },
        ],
      };

      const manager = new RedactionManager(config);
      const result = redactOne(manager, { data: 'order 12345 confirmed' });
      expect(result.redacted.data).toBe('order [NUM] confirmed');
    });

    it('should fall back to full mask when custom_pattern is missing', () => {
      const config: DatabaseRedactionConfig = {
        enabled: true,
        rules: [
          {
            field_pattern: 'data',
            pattern_type: 'exact',
            redaction_type: 'custom',
            // No custom_pattern provided
          },
        ],
      };

      const manager = new RedactionManager(config);
      const result = redactOne(manager, { data: 'sensitive' });
      expect(result.redacted.data).toBe('*********');
    });
  });

  describe('Unknown redaction type', () => {
    it('should fall back to full mask for unknown redaction type', () => {
      const config: DatabaseRedactionConfig = {
        enabled: true,
        rules: [
          {
            field_pattern: 'data',
            pattern_type: 'exact',
            redaction_type: 'unknown_type' as any,
          },
        ],
      };

      const manager = new RedactionManager(config);
      const result = redactOne(manager, { data: 'value' });
      expect(result.redacted.data).toBe('*****');
    });
  });

  describe('Replace redaction type', () => {
    it('should use default replacement text when none specified', () => {
      const config: DatabaseRedactionConfig = {
        enabled: true,
        rules: [
          {
            field_pattern: 'token',
            pattern_type: 'exact',
            redaction_type: 'replace',
            // No replacement_text
          },
        ],
      };

      const manager = new RedactionManager(config);
      const result = redactOne(manager, { token: 'abc123' });
      expect(result.redacted.token).toBe('[REDACTED]');
    });
  });

  describe('Partial mask without preserve_format', () => {
    it('should use generic partial mask when preserve_format is false', () => {
      const config: DatabaseRedactionConfig = {
        enabled: true,
        rules: [
          {
            field_pattern: 'name',
            pattern_type: 'exact',
            redaction_type: 'partial_mask',
            preserve_format: false,
          },
        ],
      };

      const manager = new RedactionManager(config);
      const result = redactOne(manager, { name: 'JohnDoe' });
      expect(result.redacted.name).toBe('J*****e');
    });
  });

  describe('Redaction with non-string values', () => {
    it('should convert numbers to string before redaction', () => {
      const config: DatabaseRedactionConfig = {
        enabled: true,
        rules: [
          {
            field_pattern: 'salary',
            pattern_type: 'exact',
            redaction_type: 'full_mask',
          },
        ],
      };

      const manager = new RedactionManager(config);
      const result = redactOne(manager, { salary: 50000 });
      expect(result.redacted.salary).toBe('*****');
    });

    it('should convert booleans to string before redaction', () => {
      const config: DatabaseRedactionConfig = {
        enabled: true,
        rules: [
          {
            field_pattern: 'active',
            pattern_type: 'exact',
            redaction_type: 'full_mask',
          },
        ],
      };

      const manager = new RedactionManager(config);
      const result = redactOne(manager, { active: true });
      expect(result.redacted.active).toBe('****');
    });
  });

  describe('Wildcard pattern edge cases', () => {
    it('should handle wildcards at start and end', () => {
      const config: DatabaseRedactionConfig = {
        enabled: true,
        rules: [
          {
            field_pattern: '*secret*',
            pattern_type: 'wildcard',
            redaction_type: 'full_mask',
          },
        ],
      };

      const manager = new RedactionManager(config);
      expect(manager.shouldRedactField('my_secret_key')).toBeTruthy();
      expect(manager.shouldRedactField('secret')).toBeTruthy();
      expect(manager.shouldRedactField('top_secret')).toBeTruthy();
      expect(manager.shouldRedactField('public_name')).toBeNull();
    });
  });

  describe('Rule with missing field_pattern', () => {
    it('should skip rules with empty field_pattern', () => {
      const config: DatabaseRedactionConfig = {
        enabled: true,
        rules: [
          {
            field_pattern: '',
            pattern_type: 'exact',
            redaction_type: 'full_mask',
          },
          {
            field_pattern: 'email',
            pattern_type: 'exact',
            redaction_type: 'full_mask',
          },
        ],
      };

      const manager = new RedactionManager(config);
      // The empty pattern rule should be skipped
      expect((manager as any).rules.size).toBe(1);
    });
  });

  describe('Case sensitive exact matching', () => {
    it('should not match different cases when case sensitive', () => {
      const config: DatabaseRedactionConfig = {
        enabled: true,
        rules: [
          {
            field_pattern: 'Email',
            pattern_type: 'exact',
            redaction_type: 'full_mask',
          },
        ],
        case_sensitive_matching: true,
      };

      const manager = new RedactionManager(config);
      expect(manager.shouldRedactField('Email')).toBeTruthy();
      expect(manager.shouldRedactField('email')).toBeNull();
      expect(manager.shouldRedactField('EMAIL')).toBeNull();
    });
  });
});

describe('RedactionPatterns - additional coverage', () => {
  describe('fullMask with non-string input', () => {
    it('should convert non-string to string', () => {
      expect(RedactionPatterns.fullMask(12345 as any)).toBe('12345');
    });
  });

  describe('partialMaskEmail edge cases', () => {
    it('should handle email with 2-char local part', () => {
      const result = RedactionPatterns.partialMaskEmail('ab@example.com');
      expect(result).toBe('a*@*****.com');
    });

    it('should handle email with 1-char local part', () => {
      const result = RedactionPatterns.partialMaskEmail('a@example.com');
      expect(result).toBe('a@*****.com');
    });

    it('should handle email with no domain dots', () => {
      const result = RedactionPatterns.partialMaskEmail('test@localhost');
      expect(result).toContain('@');
      expect(result).toContain('*');
    });

    it('should handle non-string input', () => {
      const result = RedactionPatterns.partialMaskEmail(12345 as any);
      expect(result).toBe('12345');
    });

    it('should handle empty local part after @', () => {
      const result = RedactionPatterns.partialMaskEmail('@domain.com');
      expect(result).toBeDefined();
    });
  });

  describe('partialMaskPhone edge cases', () => {
    it('should handle non-string input', () => {
      expect(RedactionPatterns.partialMaskPhone(12345 as any)).toBe('12345');
    });

    it('should handle very short numbers (less than 3 digits)', () => {
      expect(RedactionPatterns.partialMaskPhone('12')).toBe('**');
    });
  });

  describe('partialMaskGeneric edge cases', () => {
    it('should handle non-string input', () => {
      expect(RedactionPatterns.partialMaskGeneric(999 as any)).toBe('999');
    });

    it('should handle 1-char string', () => {
      expect(RedactionPatterns.partialMaskGeneric('a')).toBe('*');
    });

    it('should handle 2-char string', () => {
      expect(RedactionPatterns.partialMaskGeneric('ab')).toBe('**');
    });

    it('should handle 3-char string', () => {
      expect(RedactionPatterns.partialMaskGeneric('abc')).toBe('a**');
    });

    it('should handle 4-char string', () => {
      expect(RedactionPatterns.partialMaskGeneric('abcd')).toBe('a***');
    });
  });

  describe('customPattern', () => {
    it('should apply custom regex replacement', () => {
      expect(RedactionPatterns.customPattern('test123data456', '\\d+', 'X')).toBe('testXdataX');
    });

    it('should handle non-string input', () => {
      expect(RedactionPatterns.customPattern(42 as any, '\\d+', 'X')).toBe('42');
    });

    it('should fall back to full mask on invalid regex', () => {
      const result = RedactionPatterns.customPattern('test', '[invalid(regex', 'X');
      expect(result).toBe('****');
    });

    it('should use default replacement when not specified', () => {
      expect(RedactionPatterns.customPattern('secret123', '\\d+')).toBe('secret[REDACTED]');
    });
  });

  describe('smartPartialMask edge cases', () => {
    it('should handle non-string input', () => {
      expect(RedactionPatterns.smartPartialMask(42 as any)).toBe('42');
    });

    it('should detect and mask phone-like values', () => {
      // More than 60% digits, >= 7 digits
      const result = RedactionPatterns.smartPartialMask('5551234567');
      expect(result).toContain('*');
      expect(result).toContain('4567'); // Last 4 preserved
    });
  });
});

describe('Configuration Integration', () => {
  it('should handle complex redaction rules', () => {
    const config: DatabaseRedactionConfig = {
      enabled: true,
      rules: [
        {
          field_pattern: '/^user_.+$/',
          pattern_type: 'regex',
          redaction_type: 'custom',
          custom_pattern: '\\d+',
          replacement_text: '[NUM]',
        },
        {
          field_pattern: '*card*',
          pattern_type: 'wildcard',
          redaction_type: 'full_mask',
          mask_character: '#',
        },
      ],
      log_redacted_access: true,
      case_sensitive_matching: true,
    };

    const manager = new RedactionManager(config);
    expect((manager as any).rules.size).toBe(2);
    expect((manager as any).caseSensitive).toBe(true);
  });
});
