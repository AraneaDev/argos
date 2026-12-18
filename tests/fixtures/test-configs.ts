import type { DatabaseTypeString, DatabaseConfig } from '../../src/types/database.js';

/**
 * Test configuration fixtures for use in unit and integration tests
 */
export class TestConfigFixtures {
  /**
   * Valid PostgreSQL database configuration
   */
  static get validPostgresConfig(): DatabaseConfig {
    return {
      type: 'postgresql',
      host: 'localhost',
      port: 5432,
      database: 'test_db',
      username: 'test_user',
      password: 'test_password',
      ssl: false,
      select_only: true,
      timeout: 30000,
    };
  }

  /**
   * Valid MySQL database configuration
   */
  static get validMysqlConfig(): DatabaseConfig {
    return {
      type: 'mysql',
      host: 'mysql.example.com',
      port: 3306,
      database: 'analytics',
      username: 'analytics_user',
      password: 'secure_password',
      ssl: true,
      select_only: false,
      timeout: 45000,
    };
  }

  /**
   * Valid SQLite database configuration
   */
  static get validSqliteConfig(): DatabaseConfig {
    return {
      type: 'sqlite',
      file: './test.db',
      select_only: false,
      timeout: 10000,
    };
  }

  /**
   * Valid SQL Server database configuration
   */
  static get validMssqlConfig(): DatabaseConfig {
    return {
      type: 'mssql',
      host: 'sqlserver.company.com',
      port: 1433,
      database: 'production',
      username: 'app_user',
      password: 'app_password',
      ssl: true,
      select_only: true,
      timeout: 30000,
    };
  }

  /**
   * Database configuration with SSH tunnel
   */
  static get configWithSSH(): DatabaseConfig {
    return {
      type: 'postgresql',
      host: 'db.internal.com',
      port: 5432,
      database: 'production',
      username: 'prod_user',
      password: 'prod_password',
      ssl: true,
      select_only: true,
      timeout: 30000,
      ssh_host: 'bastion.company.com',
      ssh_port: 22,
      ssh_username: 'deploy_user',
      ssh_private_key: '/home/user/.ssh/id_rsa',
      local_port: 0,
    };
  }

  /**
   * Database configuration with SSH password auth
   */
  static get configWithSSHPassword(): DatabaseConfig {
    return {
      type: 'mysql',
      host: 'internal-mysql',
      port: 3306,
      database: 'app_db',
      username: 'app_user',
      password: 'app_password',
      ssl: false,
      select_only: false,
      timeout: 30000,
      ssh_host: 'jump.example.com',
      ssh_port: 2222,
      ssh_username: 'tunnel_user',
      ssh_password: 'tunnel_password',
      local_port: 3307,
    };
  }
}
