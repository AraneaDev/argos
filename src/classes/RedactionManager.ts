/**
 * RedactionManager - Handles field redaction for sensitive data protection
 */

import type { DatabaseRedactionConfig, FieldRedactionRule } from '../types/index.js';

// ============================================================================
// Redaction Pattern Implementations
// ============================================================================

/**
 *
 */
export class RedactionPatterns {
  /**
   * Full masking - replace entire value with mask characters
   */
  static fullMask(value: string, maskChar = '*'): string {
    if (typeof value !== 'string') return String(value);
    return maskChar.repeat(Math.min(value.length, 10));
  }

  /**
   * Partial masking for emails - preserve structure but mask content
   */
  static partialMaskEmail(email: string, maskChar = '*'): string {
    if (typeof email !== 'string' || !email.includes('@')) {
      return this.fullMask(email, maskChar);
    }

    const [localPart, domain] = email.split('@');
    if (!domain || !localPart) return this.fullMask(email, maskChar);

    // Mask local part
    let maskedLocal: string;
    if (localPart.length > 2) {
      if (localPart.includes('.')) {
        // For email like john.doe, produce j******.e (first char + asterisks + dot + last char)
        const firstChar = localPart.charAt(0);
        const lastChar = localPart.charAt(localPart.length - 1);
        const middleLength = localPart.length - 2; // Exclude first and last char

        maskedLocal = firstChar + maskChar.repeat(middleLength) + '.' + lastChar;
      } else {
        // For email without dots, use standard first/last preservation
        maskedLocal =
          localPart.charAt(0) +
          maskChar.repeat(Math.max(0, localPart.length - 2)) +
          localPart.charAt(localPart.length - 1);
      }
    } else if (localPart.length === 2) {
      maskedLocal = localPart.charAt(0) + maskChar;
    } else if (localPart.length === 1) {
      // Preserve single character
      maskedLocal = localPart;
    } else {
      maskedLocal = maskChar;
    }

    // Mask domain name but preserve TLD
    const domainParts = domain.split('.');
    if (domainParts.length >= 2) {
      const domainName = domainParts[0];
      const tld = domainParts.slice(1).join('.');
      const maskedDomain = maskChar.repeat(Math.min(domainName.length, 5)) + '.' + tld;
      return maskedLocal + '@' + maskedDomain;
    }

    return maskedLocal + '@' + maskChar.repeat(Math.min(domain.length, 5));
  }

  /**
   * Partial masking for phone numbers
   */
  static partialMaskPhone(phone: string, maskChar = '*'): string {
    if (typeof phone !== 'string') return String(phone);

    // Remove all non-digit characters for analysis
    const cleaned = phone.replace(/\D/g, '');

    if (cleaned.length >= 10) {
      // For US phone numbers (10+ digits), preserve last 4 digits
      // Also mask spaces that appear between masked digits
      let result = phone.replace(/\d(?=.*\d{4})/g, maskChar);

      // Special handling: if we have ") " pattern after masking, remove the space
      result = result.replace(/\)\s+/g, ')');

      return result;
    } else if (cleaned.length >= 7) {
      // For 7-9 digit numbers, preserve last 4 digits
      return phone.replace(/\d(?=.*\d{4})/g, maskChar);
    } else if (cleaned.length >= 3) {
      // For very short numbers, use full mask
      return this.fullMask(phone, maskChar);
    }

    return this.fullMask(phone, maskChar);
  }

  /**
   * Partial masking for generic strings - preserve first and last characters
   */
  static partialMaskGeneric(value: string, maskChar = '*'): string {
    if (typeof value !== 'string') return String(value);

    if (value.length <= 2) {
      return maskChar.repeat(value.length);
    } else if (value.length <= 4) {
      return value.charAt(0) + maskChar.repeat(value.length - 1);
    } else {
      return (
        value.charAt(0) +
        maskChar.repeat(Math.min(value.length - 2, 8)) +
        value.charAt(value.length - 1)
      );
    }
  }

  /**
   * Custom pattern replacement using regex
   */
  static customPattern(value: string, pattern: string, replacement = '[REDACTED]'): string {
    if (typeof value !== 'string') return String(value);

    try {
      return value.replace(new RegExp(pattern, 'gi'), replacement);
    } catch {
      // If regex is invalid, fall back to full masking
      return this.fullMask(value);
    }
  }

  /**
   * Smart partial masking that detects content type
   */
  static smartPartialMask(value: string, maskChar = '*'): string {
    if (typeof value !== 'string') return String(value);

    // Detect email pattern
    if (value.includes('@') && value.includes('.')) {
      return this.partialMaskEmail(value, maskChar);
    }

    // Detect phone number pattern (has many digits)
    const digitCount = (value.match(/\d/g) || []).length;
    if (digitCount >= 7 && digitCount / value.length > 0.6) {
      return this.partialMaskPhone(value, maskChar);
    }

    // Default to generic partial masking
    return this.partialMaskGeneric(value, maskChar);
  }
}

// ============================================================================
// RedactionManager Implementation
// ============================================================================

/**
 *
 */
export class RedactionManager {
  private rules: Map<string, FieldRedactionRule>;
  private caseSensitive: boolean;

  constructor(config: DatabaseRedactionConfig) {
    this.rules = new Map();
    this.caseSensitive = config.case_sensitive_matching ?? false;

    // Build rules map for efficient lookups
    for (const rule of config.rules) {
      this.addRule(rule);
    }
  }

  /**
   * Check if a field should be redacted and return the matching rule
   */
  shouldRedactField(fieldName: string): FieldRedactionRule | null {
    const searchName = this.caseSensitive ? fieldName : fieldName.toLowerCase();

    // Check exact matches first
    for (const [pattern, rule] of this.rules) {
      if (rule.pattern_type === 'exact') {
        const rulePattern = this.caseSensitive ? pattern : pattern.toLowerCase();
        if (rulePattern === searchName) {
          return rule;
        }
      }
    }

    // Then check wildcard matches
    for (const [pattern, rule] of this.rules) {
      if (rule.pattern_type === 'wildcard') {
        if (
          this.matchesWildcard(searchName, this.caseSensitive ? pattern : pattern.toLowerCase())
        ) {
          return rule;
        }
      }
    }

    // Finally check regex matches
    for (const [pattern, rule] of this.rules) {
      if (rule.pattern_type === 'regex') {
        try {
          const flags = this.caseSensitive ? 'g' : 'gi';
          const regex = new RegExp(pattern, flags);
          if (regex.test(fieldName)) {
            return rule;
          }
        } catch {
          // An invalid pattern matches nothing.
        }
      }
    }

    return null;
  }

  /**
   * Apply specific redaction pattern to a value
   */
  applyRedaction(value: unknown, rule: FieldRedactionRule): unknown {
    // Handle null/undefined values - should not happen due to earlier check
    if (value === null || value === undefined) return value;

    // Convert to string for redaction
    const stringValue = String(value);
    const maskChar = rule.mask_character || '*';

    switch (rule.redaction_type) {
      case 'full_mask':
        return RedactionPatterns.fullMask(stringValue, maskChar);

      case 'partial_mask':
        if (rule.preserve_format) {
          return RedactionPatterns.smartPartialMask(stringValue, maskChar);
        } else {
          return RedactionPatterns.partialMaskGeneric(stringValue, maskChar);
        }

      case 'replace':
        return rule.replacement_text || '[REDACTED]';

      case 'custom':
        if (rule.custom_pattern) {
          return RedactionPatterns.customPattern(
            stringValue,
            rule.custom_pattern,
            rule.replacement_text || '[REDACTED]'
          );
        } else {
          return RedactionPatterns.fullMask(stringValue, maskChar);
        }

      default:
        return RedactionPatterns.fullMask(stringValue, maskChar);
    }
  }

  /**
   * Check if a field name matches a wildcard pattern
   */
  private matchesWildcard(fieldName: string, pattern: string): boolean {
    // '*' is the only wildcard; every other regex metacharacter is escaped so it
    // matches itself. '?' used to be left unescaped, which made a pattern like
    // '?ssn' an invalid regex. That threw, was swallowed, and the rule then
    // matched nothing at all - a field the operator had asked to protect was
    // returned in the clear, with only a log line to say so.
    //
    // With every metacharacter escaped the expression cannot fail to compile, so
    // there is nothing left to catch. Were that ever to change, the throw should
    // reach the caller and fail the query rather than quietly drop a rule.
    const regexPattern = pattern
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&') // Escape regex special chars except *
      .replace(/\*/g, '.*'); // Convert * to .*

    return new RegExp(`^${regexPattern}$`).test(fieldName);
  }

  /**
   * Add a redaction rule
   */
  private addRule(rule: FieldRedactionRule): void {
    // Validate rule
    if (!rule.field_pattern) {
      return;
    }

    this.rules.set(rule.field_pattern, rule);
  }
}
